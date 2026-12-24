/** Chat del navegador con Copilot: SDK oficial y, si no arranca o está apagado, la conexión directa. */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  AUTO_MODEL,
  type GithubChatRequest,
  githubModelsChatCompletion,
  githubModelsChatCompletionStream,
  isModelUnavailableError,
  withoutAuto,
} from './_copilot';
import type { SdkChatReply } from './_sdk-engine';
import type { ChatDelta } from './_sdk-reply';

type SdkChat = (
  token: string,
  request: GithubChatRequest,
  options?: { onDelta?: (delta: ChatDelta) => void; onThinking?: () => void },
) => Promise<SdkChatReply>;

/** GITHUB_COPILOT_ENGINE=direct apaga el SDK sin cambiar código. */
export function isSdkEnabled(): boolean {
  return process.env['GITHUB_COPILOT_ENGINE'] !== 'direct';
}

/** Prueba con el SDK; solo si no arrancó (nada respondido todavía) sigue por la conexión directa. */
export async function withDirectFallback<T>(viaSdk: () => Promise<T>, direct: () => Promise<T>): Promise<T> {
  if (!isSdkEnabled()) return direct();
  try {
    return await viaSdk();
  } catch (error) {
    if ((error as Error)?.name !== 'SdkUnavailableError') throw error;
    console.error('[COPILOT_SDK] no disponible, se usa la conexión directa:', (error as Error).message);
    return direct();
  }
}

export interface ChatCall {
  token: string;
  /** Modelos a probar en orden: el pedido y el de la conexión. */
  chain: string[];
  request: Omit<GithubChatRequest, 'model'>;
  stream: boolean;
}

export async function answerChat(call: ChatCall, res: VercelResponse, sdkChat: SdkChat): Promise<void> {
  const { token, chain, request, stream } = call;
  const automatic = chain.includes(AUTO_MODEL);
  const chat: SdkChat = async (...args) => {
    const reply = await sdkChat(...args);
    return automatic ? { ...reply, autoModel: autoChoice(args[1].model, reply) } : reply;
  };
  await withDirectFallback(
    () => withModelFallback(chain, (model) => answerWithSdk(token, { ...request, model }, stream, res, chat)),
    async () => answerDirect({ ...call, chain: await withoutAuto(token, chain) }, res),
  );
}

/** El modelo que respondió con «Automático»: el que eligió Copilot ahora o en un paso anterior. */
function autoChoice(requested: string, reply: SdkChatReply): string | undefined {
  return requested === AUTO_MODEL ? (reply.chosenModel ?? reply.model) : requested;
}

async function answerWithSdk(
  token: string,
  request: GithubChatRequest,
  stream: boolean,
  res: VercelResponse,
  sdkChat: SdkChat,
): Promise<void> {
  if (!stream) {
    const reply = await sdkChat(token, request);
    const message = {
      role: 'assistant',
      content: reply.content || null,
      ...(reply.toolCalls.length ? { tool_calls: reply.toolCalls } : {}),
    };
    res.status(200).json({
      model: reply.model,
      choices: [{ index: 0, message, finish_reason: reply.finishReason }],
      usage: usageOf(reply),
    });
    return;
  }

  const sse = new SseWriter(res);
  try {
    const reply = await sdkChat(token, request, {
      onDelta: (delta) => sse.data({ choices: [{ index: 0, delta }] }),
      onThinking: () => sse.comment('razonando'),
    });
    sse.data({
      model: reply.model,
      choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason }],
      usage: usageOf(reply),
    });
  } catch (error) {
    // Sin nada enviado, el error viaja con su código HTTP (cupo, modelo no disponible, SDK sin arrancar).
    if (!sse.started) throw error;
    console.error('[COPILOT_SDK][STREAM_ERROR]', (error as Error)?.message);
    sse.data({ error: true, message: (error as Error)?.message || 'Stream interrumpido' });
  }
  sse.end();
}

function usageOf(reply: SdkChatReply) {
  return {
    ...reply.usage,
    ...(reply.reasoningEffort ? { reasoning_effort: reply.reasoningEffort } : {}),
    ...(reply.autoModel ? { auto_model: reply.autoModel } : {}),
    ...(reply.probe ? { probe: reply.probe } : {}),
  };
}

/** Conexión directa: la respuesta de Copilot ya viene en el formato de la app y se pasa tal cual. */
async function answerDirect({ token, chain, request, stream }: ChatCall, res: VercelResponse): Promise<void> {
  if (!stream) {
    const completion = await withModelFallback(chain, (model) =>
      githubModelsChatCompletion(token, { ...request, model }),
    );
    res.status(200).json(completion);
    return;
  }
  // Los errores de modelo llegan antes de enviar headers: se prueba el siguiente de la cadena.
  const upstream = await withModelFallback(chain, (model) =>
    githubModelsChatCompletionStream(token, { ...request, model }),
  );
  const sse = new SseWriter(res);
  try {
    for await (const chunk of upstream.body) sse.raw(chunk);
  } catch (error) {
    console.error('[GITHUB_MODELS][CHAT][STREAM_ERROR]', (error as Error)?.message || error);
    sse.data({ error: true, message: (error as Error)?.message || 'Stream interrumpido' });
  }
  sse.end();
}

/** Respuesta por partes (SSE): los headers salen con el primer dato y mantienen viva la conexión. */
class SseWriter {
  started = false;

  constructor(private readonly res: VercelResponse) {}

  data(value: unknown): void {
    this.raw(`data: ${JSON.stringify(value)}\n\n`);
  }

  comment(text: string): void {
    this.raw(`: ${text}\n\n`);
  }

  raw(chunk: string | Uint8Array): void {
    this.open();
    this.res.write(chunk);
    (this.res as { flush?: () => void }).flush?.();
  }

  end(): void {
    this.raw('data: [DONE]\n\n');
    this.res.end();
  }

  private open(): void {
    if (this.started) return;
    this.started = true;
    this.res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    this.res.setHeader('Cache-Control', 'no-cache, no-transform');
    this.res.setHeader('Connection', 'keep-alive');
    this.res.setHeader('X-Accel-Buffering', 'no');
    this.res.flushHeaders?.();
  }
}

/** Prueba cada modelo de la cadena; pasa al siguiente solo si el error dice que ese modelo no está disponible. */
async function withModelFallback<T>(chain: string[], call: (model: string) => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < chain.length; i++) {
    try {
      const result = await call(chain[i]);
      if (i > 0) console.warn(`[GITHUB_MODELS][CHAT] modelo ${chain[0]} no disponible; se usó ${chain[i]}`);
      return result;
    } catch (error) {
      lastError = error;
      const { status, message } = (error ?? {}) as { status?: number; message?: string };
      if (i < chain.length - 1 && isModelUnavailableError(Number(status) || 0, String(message || ''))) continue;
      throw error;
    }
  }
  throw lastError;
}
