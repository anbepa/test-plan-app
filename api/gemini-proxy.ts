import { VercelRequest, VercelResponse } from '@vercel/node';
import { createRetrier, nodeDeps, readProviderJson, type AiProxyDeps } from './_ai-retry';
import { withSession } from './_ai-session';
import { describeGeminiError } from './_gemini-errors';
import { resolveImageUrls } from './_gemini-images';
import { getAuthenticatedUser } from './integrations/azure-devops/_shared';

const MODEL_VERSION = 'gemini-2.5-flash-lite';
const RETRY = {
  provider: 'Gemini',
  minIntervalMs: 5000,
  rateLimitBackoffMs: 2500,
  serverErrorBackoffMs: 1000,
  maxAttempts: 3,
};

/** Handler del proxy con sus dependencias (cada instancia lleva su propio turno entre peticiones). */
export function createGeminiProxy(deps: AiProxyDeps = nodeDeps) {
  const withRetry = createRetrier(deps, RETRY);

  const callGemini = (apiKey: string, apiBody: unknown) =>
    withRetry(async () =>
      readProviderJson(
        await deps.fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_VERSION}:generateContent?key=${apiKey}`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(apiBody) },
        ),
      ),
    );

  return async (request: VercelRequest, response: VercelResponse) => {
    if (request.method !== 'POST') {
      return response.status(405).json({
        error: 'Método no permitido. Solo se aceptan peticiones POST.',
        userMessage: 'Método no permitido',
      });
    }

    try {
      const apiKey = deps.env('GEMINI_API_KEY');
      if (!apiKey) {
        console.error('[ERROR] GEMINI_API_KEY no configurada');
        return response.status(500).json({
          error: 'GEMINI_API_KEY not configured',
          userMessage: 'La API key de Gemini no está configurada. Contacta al administrador.',
          technicalDetails: 'Variable de entorno GEMINI_API_KEY no encontrada',
        });
      }

      // La app envía { action, payload }; también se acepta el cuerpo de Gemini directo.
      const apiBody = request.body.payload || request.body;
      if (!apiBody.contents || !apiBody.generationConfig) {
        return response.status(400).json({
          error: 'Bad Request',
          userMessage: 'La solicitud no contiene los datos necesarios (contents y generationConfig).',
          technicalDetails: 'Missing required fields: contents or generationConfig',
        });
      }

      await resolveImageUrls(deps, apiBody);
      return response.status(200).json(await callGemini(apiKey, apiBody));
    } catch (error) {
      console.error('[ERROR] Gemini API error:', error);
      const { userMessage, technicalDetails } = describeGeminiError(error);
      return response
        .status(500)
        .json({ error: userMessage, userMessage, technicalDetails, timestamp: new Date().toISOString() });
    }
  };
}

// Solo usuarios con sesión de la app pueden gastar la API key del proveedor.
export default withSession(createGeminiProxy(), getAuthenticatedUser);
