import { VercelRequest, VercelResponse } from '@vercel/node';
import { describeAiError, knownAiError } from './_ai-errors';
import { createRetrier, nodeDeps, readProviderJson, type AiProxyDeps } from './_ai-retry';
import { withSession } from './_ai-session';
import { getAuthenticatedUser } from './integrations/azure-devops/_shared';

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const RETRY = {
  provider: 'DeepSeek',
  minIntervalMs: 1000,
  rateLimitBackoffMs: 2000,
  serverErrorBackoffMs: 1000,
  maxAttempts: 3,
};

/** Handler del proxy con sus dependencias (cada instancia lleva su propio turno entre peticiones). */
export function createDeepseekProxy(deps: AiProxyDeps = nodeDeps) {
  const withRetry = createRetrier(deps, RETRY);

  const callDeepseek = (apiKey: string, apiBody: unknown) =>
    deps.fetch(DEEPSEEK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(apiBody),
    });

  return async (request: VercelRequest, response: VercelResponse) => {
    if (request.method !== 'POST') {
      return response.status(405).json({
        error: 'Método no permitido. Solo se aceptan peticiones POST.',
        userMessage: 'Método no permitido',
      });
    }

    try {
      const apiKey = deps.env('DEEPSEEK_API_KEY');
      if (!apiKey) {
        console.error('[ERROR] DEEPSEEK_API_KEY no configurada');
        return response.status(500).json({
          error: 'DEEPSEEK_API_KEY not configured',
          userMessage: 'La API key de DeepSeek no está configurada.',
          technicalDetails: 'Variable de entorno DEEPSEEK_API_KEY no encontrada',
        });
      }

      // La app envía { action, payload }; también se acepta el cuerpo de DeepSeek directo.
      const apiBody = request.body.payload || request.body;
      apiBody.model ||= deps.env('DEEPSEEK_MODEL') || 'deepseek-flash';
      if (!apiBody.messages) {
        return response.status(400).json({
          error: 'Bad Request',
          userMessage: 'La solicitud no contiene "messages".',
          technicalDetails: 'Missing required field: messages',
        });
      }

      if (apiBody.stream === true) return await forwardStream(await callDeepseek(apiKey, apiBody), response);

      const result = await withRetry(async () => readProviderJson(await callDeepseek(apiKey, apiBody)));
      return response.status(200).json(result);
    } catch (error) {
      console.error('[ERROR] DeepSeek API error:', error);
      const { status, userMessage, technicalDetails } = describeAiError(error);
      return response
        .status(status)
        .json({ error: userMessage, userMessage, technicalDetails, timestamp: new Date().toISOString() });
    }
  };
}

/** Reenvía la respuesta en streaming (SSE) al cliente, sin acumularla. */
async function forwardStream(upstream: any, response: VercelResponse): Promise<unknown> {
  if (!upstream.ok) {
    const error = await upstream.json().catch(() => ({}));
    console.error('[ERROR] DeepSeek Stream Error:', JSON.stringify(error));
    const known = knownAiError(upstream.status, JSON.stringify(error));
    return response.status(upstream.status).json(known ? { ...error, userMessage: known.userMessage } : error);
  }

  response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  response.setHeader('Cache-Control', 'no-cache, no-transform');
  response.setHeader('Connection', 'keep-alive');
  // Evita que proxies/CDN acumulen el stream en buffer
  response.setHeader('X-Accel-Buffering', 'no');
  response.flushHeaders?.();

  try {
    for await (const chunk of upstream.body) {
      response.write(chunk);
      (response as any).flush?.();
    }
  } catch (error: any) {
    console.error('[STREAM] Error durante el SSE:', error?.message || error);
    // Evento de error, para que el cliente no se quede sin señal
    response.write(`data: ${JSON.stringify({ error: true, message: error?.message || 'Stream interrumpido' })}\n\n`);
  }
  response.write('data: [DONE]\n\n');
  response.end();
  return undefined;
}

// Solo usuarios con sesión de la app pueden gastar la API key del proveedor.
export default withSession(createDeepseekProxy(), getAuthenticatedUser);
