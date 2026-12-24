import { ChatMessage, LlmUsage } from './code-agent-runner';

/**
 * Lector del streaming (SSE, formato OpenAI) de DeepSeek y GitHub Models con herramientas.
 * Arma el mensaje final (texto, razonamiento y tool_calls) y avisa el texto de la respuesta
 * mientras se escribe: el contenido normal o, si el modelo llama a "answer", su argumento.
 */
export interface StreamedChat {
  message: ChatMessage;
  usage?: LlmUsage;
  model?: string;
  /** La respuesta quedó a medias: llegó al máximo de tokens o el stream se cortó sin terminar. */
  truncated?: boolean;
}

/** Fragmento SSE (formato OpenAI) tal como lo envía el proveedor. */
interface StreamChunk {
  error?: { message?: string } | string | boolean;
  /** Código HTTP que habría tenido el error si la respuesta no hubiera empezado. */
  status?: number;
  message?: string;
  model?: string;
  usage?: LlmUsage;
  choices?: StreamChoice[];
}

interface StreamChoice {
  finish_reason?: string | null;
  delta?: StreamDelta;
  message?: StreamDelta;
}

interface StreamDelta {
  content?: unknown;
  reasoning_content?: unknown;
  tool_calls?: StreamToolCallPart[];
}

interface StreamToolCallPart {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface ToolCallDraft {
  id: string;
  name: string;
  args: string;
}

export async function readChatStream(
  chunks: AsyncIterable<string>,
  onText: (text: string) => void = () => {},
  answerTool = 'answer',
): Promise<StreamedChat> {
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage: LlmUsage | undefined;
  let model: string | undefined;
  let lastText = '';
  let done = false;
  let finishReason = '';
  const calls = new Map<number, ToolCallDraft>();

  const notify = () => {
    const answerCall = [...calls.values()].find((call) => call.name === answerTool);
    const text = answerCall ? partialJsonString(answerCall.args, 'answer') : calls.size ? '' : content;
    if (text !== lastText) {
      lastText = text;
      onText(text);
    }
  };

  const handle = (line: string) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === '[DONE]') {
      done = true;
      return;
    }
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    if (chunk?.error) {
      const message = typeof chunk.error === 'object' ? chunk.error.message : chunk.message;
      throw Object.assign(new Error(message || 'El proveedor cortó la respuesta.'), {
        status: chunk.status ?? 502,
        error: { message },
      });
    }
    if (chunk.model) model = chunk.model;
    if (chunk.usage) usage = chunk.usage;
    for (const choice of chunk.choices || []) {
      if (choice?.finish_reason) finishReason = String(choice.finish_reason);
      const delta = choice?.delta || choice?.message || {};
      if (typeof delta.content === 'string') content += delta.content;
      if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
      for (const part of delta.tool_calls || []) {
        // Algunos proveedores no mandan "index": se usa el id o la posición.
        const index =
          typeof part.index === 'number' ? part.index : [...calls.values()].findIndex((call) => call.id === part.id);
        const key = index >= 0 ? index : calls.size;
        const draft = calls.get(key) || { id: '', name: '', args: '' };
        if (part.id) draft.id = part.id;
        if (part.function?.name) draft.name += part.function.name;
        if (part.function?.arguments) draft.args += part.function.arguments;
        calls.set(key, draft);
      }
    }
    notify();
  };

  for await (const piece of chunks) {
    buffer += piece;
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      handle(line);
    }
    if (done) break;
  }
  if (buffer.trim()) handle(buffer.trim());

  if (!content && !calls.size) throw Object.assign(new Error('Respuesta vacía del proveedor de IA.'), { status: 502 });
  const toolCalls = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, call]) => ({
      id: call.id || `call_${index}`,
      type: 'function',
      function: { name: call.name, arguments: call.args || '{}' },
    }));
  const message: ChatMessage = {
    role: 'assistant',
    content: content || null,
    ...(toolCalls.length ? { tool_calls: toolCalls as unknown } : {}),
    ...(reasoning ? { reasoning_content: reasoning } : {}),
  } as ChatMessage;
  return { message, usage, model, truncated: finishReason === 'length' || (!done && !finishReason) };
}

/** Cuerpo de una respuesta fetch como texto por partes. */
export async function* streamText(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
    const rest = decoder.decode();
    if (rest) yield rest;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Valor (posiblemente incompleto) de un campo string dentro de un JSON que aún se está escribiendo:
 * partialJsonString('{"answer": "Hola\\nmun', 'answer') → "Hola\nmun".
 */
export function partialJsonString(json: string, key: string): string {
  const start = json.match(new RegExp(`"${key}"\\s*:\\s*"`));
  if (!start || start.index === undefined) return '';
  let i = start.index + start[0].length;
  let out = '';
  while (i < json.length) {
    const ch = json[i];
    if (ch === '"') break;
    if (ch !== '\\') {
      out += ch;
      i++;
      continue;
    }
    const next = json[i + 1];
    if (next === undefined) break; // escape cortado: esperar el siguiente trozo
    const simple: Record<string, string> = {
      n: '\n',
      t: '\t',
      r: '\r',
      b: '\b',
      f: '\f',
      '"': '"',
      '\\': '\\',
      '/': '/',
    };
    if (next in simple) {
      out += simple[next];
      i += 2;
      continue;
    }
    if (next === 'u') {
      const hex = json.slice(i + 2, i + 6);
      if (hex.length < 4) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 6;
      continue;
    }
    out += next;
    i += 2;
  }
  return out;
}
