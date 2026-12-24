/** Escucha una sesión del SDK de Copilot y arma la respuesta en el formato OpenAI que ya usa la app. */
import { ApiError } from '../../_session';

/** Lo que se usa de una sesión del SDK (así se prueba sin el SDK). */
export interface SdkSession {
  on(handler: (event: { type: string; data: unknown }) => void): () => void;
  /** Pide la respuesta a la conversación ya cargada, sin agregar ningún mensaje. */
  answer(): Promise<unknown>;
}

interface ChatToolCall {
  index?: number;
  id?: string;
  type?: 'function';
  function: { name?: string; arguments: string };
}

export interface ChatDelta {
  content?: string;
  tool_calls?: ChatToolCall[];
}

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details: { cached_tokens: number };
}

export interface SdkReply {
  model?: string;
  content: string;
  toolCalls: ChatToolCall[];
  finishReason: 'stop' | 'tool_calls' | 'length';
  usage?: ChatUsage;
  /** Nivel con el que razonó el modelo, según el SDK. */
  effort?: string;
  probe?: unknown;
}

export interface ReplyOptions {
  timeoutMs: number;
  /** Texto y herramientas a medida que el modelo escribe. */
  onDelta?: (delta: ChatDelta) => void;
  /** El modelo está razonando: aún no hay texto, pero la respuesta va en camino. */
  onThinking?: () => void;
}

interface Failure {
  statusCode?: number;
  message?: string;
  errorType?: string;
  retryAttempt?: number;
}

/** Cortes de red (sin código HTTP) que el SDK puede reintentar antes de avisar a la app. */
const MAX_NETWORK_RETRIES = 2;

export function readReply(session: SdkSession, options: ReplyOptions): Promise<SdkReply> {
  return new Promise<SdkReply>((resolve, reject) => {
    const indexes = new Map<string, number>();
    let usage: ChatUsage | undefined;
    let model: string | undefined;
    let effort: string | undefined;
    let probe: unknown;
    let truncated = false;

    const timer = setTimeout(
      () => finish(() => reject(new ApiError(504, 'La respuesta de Copilot excedió el tiempo de espera.'))),
      options.timeoutMs,
    );
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      unsubscribe();
      settle();
    };
    const fail = (failure: Failure): void => finish(() => reject(toApiError(failure)));

    const unsubscribe = session.on(({ type, data }) => {
      switch (type) {
        case 'assistant.reasoning_delta':
          options.onThinking?.();
          break;
        case 'assistant.message_delta':
          options.onDelta?.({ content: (data as { deltaContent: string }).deltaContent });
          break;
        case 'assistant.tool_call_delta':
          options.onDelta?.(toolDelta(data as ToolCallDelta, indexes));
          break;
        case 'assistant.usage': {
          const event = data as UsageEvent;
          usage = toUsage(event);
          model = event.model;
          effort = event.reasoningEffort;
          const raw = data as Record<string, unknown>;
          probe = {
            nano: (raw['copilotUsage'] as { totalNanoAiu?: number } | undefined)?.totalNanoAiu,
            m: event.model,
            auto: raw['isAuto'],
            i: event.inputTokens,
            r: event.cacheReadTokens,
            w: raw['cacheWriteTokens'],
            o: event.outputTokens,
          };
          truncated = /length|max_tokens/.test(event.finishReason ?? '');
          break;
        }
        case 'assistant.message': {
          const message = data as AssistantMessage;
          const calls = (message.toolRequests ?? []).map(toChatToolCall);
          // Los modelos que no envían las herramientas por partes las entregan aquí completas.
          const missing = calls.filter((call) => !indexes.has(call.id ?? ''));
          if (missing.length) options.onDelta?.({ tool_calls: missing });
          finish(() =>
            resolve({
              model: model ?? message.model,
              content: message.content,
              toolCalls: calls.map(({ index: _index, ...call }) => call),
              finishReason: truncated ? 'length' : calls.length ? 'tool_calls' : 'stop',
              usage,
              ...(effort ? { effort } : {}),
              ...(probe ? { probe } : {}),
            }),
          );
          break;
        }
        case 'model.call_failure': {
          // El SDK espera y reintenta en silencio. Con el cupo agotado, la sesión vencida o el proveedor
          // caído se avisa ya: la app muestra el motivo o reintenta ella.
          const failure = data as Failure;
          const status = failure.statusCode ?? 0;
          const outOfRetries = !status && (failure.retryAttempt ?? 0) >= MAX_NETWORK_RETRIES;
          if (outOfRetries || status >= 500 || [401, 402, 429].includes(status)) fail(failure);
          break;
        }
        case 'session.error':
          fail(data as Failure);
          break;
      }
    });

    session.answer().catch((error: Error) => fail({ message: error.message }));
  });
}

/** El modelo que eligió Copilot con «Automático». Se sabe antes de que empiece a escribir. */
export function readChosenModel(session: SdkSession, timeoutMs: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const finish = (model?: string): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve(model);
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    const unsubscribe = session.on(({ type, data }) => {
      const model = (data as { model?: string } | undefined)?.model;
      if (/^(session\.tools_updated|model\.call_start|assistant\.usage)$/.test(type) && model && model !== 'auto') {
        finish(model);
      }
      // El motivo lo dará la respuesta, que pasa por el mismo error.
      if (type === 'session.error') finish();
    });
    session.answer().catch(() => finish());
  });
}

interface ToolCallDelta {
  toolCallId: string;
  toolName?: string;
  inputDelta: string;
}

interface UsageEvent {
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  finishReason?: string;
  reasoningEffort?: string;
}

interface AssistantMessage {
  content: string;
  model?: string;
  toolRequests?: { toolCallId: string; name: string; arguments?: unknown }[];
}

function toolDelta(delta: ToolCallDelta, indexes: Map<string, number>): ChatDelta {
  const known = indexes.get(delta.toolCallId);
  if (known !== undefined) return { tool_calls: [{ index: known, function: { arguments: delta.inputDelta } }] };
  const index = indexes.size;
  indexes.set(delta.toolCallId, index);
  return {
    tool_calls: [
      {
        index,
        id: delta.toolCallId,
        type: 'function',
        function: { name: delta.toolName, arguments: delta.inputDelta },
      },
    ],
  };
}

function toChatToolCall(
  request: { toolCallId: string; name: string; arguments?: unknown },
  index: number,
): ChatToolCall & { index: number } {
  return {
    index,
    id: request.toolCallId,
    type: 'function',
    function: { name: request.name, arguments: JSON.stringify(request.arguments ?? {}) },
  };
}

function toUsage(event: UsageEvent): ChatUsage {
  const prompt = event.inputTokens ?? 0;
  const completion = event.outputTokens ?? 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: event.cacheReadTokens ?? 0 },
  };
}

/** Error del SDK → error de la app, con los mismos códigos y mensajes de la conexión directa. */
export function toApiError(failure: Failure): ApiError {
  const status = failure.statusCode ?? 0;
  const detail = failure.message || `HTTP ${status || 'desconocido'}`;
  if (status === 401 || failure.errorType === 'authentication') {
    return new ApiError(401, 'Token de GitHub inválido o expirado para inferencia.');
  }
  if (status === 402 || status === 429 || /quota|rate_limit/.test(failure.errorType ?? '')) {
    return new ApiError(429, 'Se alcanzó el límite de uso de GitHub Models. Intenta más tarde.');
  }
  if (status === 404) {
    return new ApiError(404, 'El modelo o el endpoint de GitHub Models no está disponible para tu cuenta.');
  }
  return new ApiError(502, `GitHub Models devolvió un error: ${detail}`);
}
