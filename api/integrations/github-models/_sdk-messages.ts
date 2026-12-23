/** Traduce el chat de la app (formato OpenAI) a una conversación del SDK de Copilot. Sin red ni SDK: solo datos. */
import type { GithubChatMessage, GithubChatRequest } from './_copilot';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface SdkToolRequest {
  toolCallId: string;
  name: string;
  arguments: { [key: string]: Json };
}

/** Registros que el SDK acepta para cargar una conversación previa. */
export type SdkHistoryEvent =
  | { type: 'user.message'; data: { content: string } }
  | { type: 'assistant.message'; data: { messageId: string; content: string; toolRequests?: SdkToolRequest[] } }
  | { type: 'tool.execution_start'; data: { toolCallId: string; toolName: string; arguments: { [key: string]: Json } } }
  | { type: 'tool.execution_complete'; data: { toolCallId: string; success: boolean; result: { content: string } } };

export interface SdkTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** El navegador ejecuta las herramientas y pide sus propias aprobaciones: el SDK no debe pedir otra. */
  skipPermission: true;
}

export interface SdkTurn {
  system: string;
  history: SdkHistoryEvent[];
  prompt: string;
  tools: SdkTool[];
}

interface OpenAiToolCall {
  id?: string;
  function?: { name?: string; arguments?: string };
}

/**
 * El SDK solo responde a un mensaje del usuario, así que tras los resultados de las herramientas va este.
 * Se repite en el mismo lugar en los pasos siguientes: la conversación solo crece y la caché del modelo sirve.
 */
export const CONTINUE_PROMPT = 'Continúa con los resultados.';

const JSON_ONLY = 'Responde únicamente con un objeto JSON válido, sin texto adicional ni bloques de código.';

export function toSdkTurn(request: GithubChatRequest): SdkTurn {
  const system = request.messages.filter((m) => m.role === 'system').map((m) => m.content ?? '');
  if (request.response_format?.type === 'json_object') system.push(JSON_ONLY);

  const forced = (request.tool_choice as { function?: { name?: string } } | undefined)?.function?.name;
  const history = toHistory(request.messages.filter((m) => m.role !== 'system'));
  // El último mensaje del usuario es la pregunta; lo anterior es historia.
  const last = history[history.length - 1];
  let prompt = CONTINUE_PROMPT;
  if (last?.type === 'user.message') {
    history.pop();
    prompt = last.data.content;
  }

  return {
    system: system.filter(Boolean).join('\n\n'),
    history,
    prompt: forced ? `${prompt}\n\nResponde ahora llamando a la herramienta \`${forced}\`.` : prompt,
    // El SDK no puede obligar a usar una herramienta: se ofrece solo esa y se pide en el mensaje.
    tools: toSdkTools(request.tools).filter((tool) => !forced || tool.name === forced),
  };
}

function toHistory(messages: GithubChatMessage[]): SdkHistoryEvent[] {
  const events: SdkHistoryEvent[] = [];
  messages.forEach((message, index) => {
    const content = message.content ?? '';
    if (message.role === 'user') {
      events.push({ type: 'user.message', data: { content } });
    } else if (message.role === 'assistant') {
      if (events[events.length - 1]?.type === 'tool.execution_complete') {
        events.push({ type: 'user.message', data: { content: CONTINUE_PROMPT } });
      }
      events.push(...assistantEvents(message, index, toolResults(messages, index)));
    }
    // Los mensajes "tool" ya salieron junto a la respuesta que los pidió.
  });
  return events;
}

/** Resultados que siguen a una respuesta con herramientas (los ids pueden repetirse en otros pasos). */
function toolResults(messages: GithubChatMessage[], assistantIndex: number): Map<string, string> {
  const results = new Map<string, string>();
  for (let i = assistantIndex + 1; messages[i]?.role === 'tool'; i++) {
    results.set(messages[i].tool_call_id ?? '', messages[i].content ?? '');
  }
  return results;
}

function assistantEvents(message: GithubChatMessage, index: number, results: Map<string, string>): SdkHistoryEvent[] {
  const calls = ((message.tool_calls ?? []) as OpenAiToolCall[]).filter((call) => call.function?.name);
  const requests = calls.map((call, position): SdkToolRequest => ({
    toolCallId: call.id || `call_${index}_${position}`,
    name: call.function?.name ?? '',
    arguments: parseArguments(call.function?.arguments),
  }));
  return [
    {
      type: 'assistant.message',
      data: {
        messageId: `paso-${index}`,
        content: message.content ?? '',
        ...(requests.length ? { toolRequests: requests } : {}),
      },
    },
    ...requests.flatMap((request, position): SdkHistoryEvent[] => {
      const { toolCallId, name: toolName } = request;
      const result = results.get(calls[position].id ?? '');
      return [
        { type: 'tool.execution_start', data: { toolCallId, toolName, arguments: request.arguments } },
        {
          type: 'tool.execution_complete',
          data: { toolCallId, success: result !== undefined, result: { content: result || 'Sin resultado.' } },
        },
      ];
    }),
  ];
}

/** Una respuesta cortada puede traer los argumentos a medias: se envía sin ellos en vez de fallar. */
function parseArguments(raw: string | undefined): { [key: string]: Json } {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as { [key: string]: Json }) : {};
  } catch {
    return {};
  }
}

function toSdkTools(tools: unknown[] | undefined): SdkTool[] {
  return (tools ?? []).flatMap((tool) => {
    const fn = (tool as { function?: { name?: string; description?: string; parameters?: Record<string, unknown> } })
      .function;
    if (!fn?.name) return [];
    return [
      {
        name: fn.name,
        description: fn.description ?? '',
        parameters: fn.parameters ?? { type: 'object', properties: {} },
        skipPermission: true as const,
      },
    ];
  });
}
