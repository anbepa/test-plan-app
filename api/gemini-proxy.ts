import { VercelRequest, VercelResponse } from '@vercel/node';
import nodeFetch from 'node-fetch';
import { withSession } from './_ai-session';
import { getAuthenticatedUser } from './integrations/azure-devops/_shared';

const MIN_REQUEST_INTERVAL = 5000; // 5 segundos entre peticiones
const MODEL_VERSION = 'gemini-2.5-flash-lite';

/** Red, entorno y reloj del proxy: se inyectan para probarlo sin red ni esperas reales. */
export interface GeminiProxyDeps {
  fetch: (url: string, init?: any) => Promise<any>;
  env: (name: string) => string | undefined;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const nodeDeps: GeminiProxyDeps = {
  fetch: (url, init) => nodeFetch(url, init),
  env: (name) => process.env[name],
  sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

interface ProxyContext extends GeminiProxyDeps {
  lastRequestTime: number;
}

async function waitForRateLimit(ctx: ProxyContext): Promise<void> {
  const now = ctx.now();
  const timeSinceLastRequest = now - ctx.lastRequestTime;

  if (timeSinceLastRequest < MIN_REQUEST_INTERVAL) {
    const waitTime = MIN_REQUEST_INTERVAL - timeSinceLastRequest;
    console.log(`[Rate Limiting] Esperando ${waitTime}ms antes de la siguiente petición`);
    await ctx.sleep(waitTime);
  }

  ctx.lastRequestTime = ctx.now();
}

async function callGeminiRestWithRetry(
  ctx: ProxyContext,
  apiKey: string,
  apiBody: any,
  maxRetries = 3
): Promise<any> {
  let lastError: Error | null = null;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_VERSION}:generateContent?key=${apiKey}`;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await waitForRateLimit(ctx);

      console.log(`[API] Calling Gemini ${MODEL_VERSION} (Attempt ${attempt}/${maxRetries})`);

      const response = await ctx.fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(apiBody)
      });

      const responseData = await response.json();

      if (!response.ok) {
        throw new Error(JSON.stringify(responseData));
      }

      console.log(`[SUCCESS] Respuesta de Gemini exitosa en intento ${attempt}`);
      return responseData;

    } catch (error: any) {
      lastError = error;
      const errorMessage = error?.message || String(error);
      const isRateLimit = errorMessage.includes('429') ||
        errorMessage.includes('Resource exhausted') ||
        errorMessage.includes('Too Many Requests');

      if (isRateLimit) {
        if (attempt < maxRetries) {
          const backoffTime = Math.pow(2, attempt) * 2500;
          console.log(`[WARNING] Error 429 detectado. Reintentando en ${backoffTime}ms (intento ${attempt}/${maxRetries})`);
          await ctx.sleep(backoffTime);
          continue;
        }
      } else {
        // Si no es error de rate limit, rompemos el loop (salvo que queramos reintentar errores 5xx también)
        if (attempt < maxRetries && (errorMessage.includes('500') || errorMessage.includes('Internal Server Error'))) {
          const backoffTime = Math.pow(2, attempt) * 1000;
          console.log(`[WARNING] Error 500 detectado. Reintentando en ${backoffTime}ms`);
          await ctx.sleep(backoffTime);
          continue;
        }
        break;
      }
    }
  }

  throw lastError;
}

function getErrorMessage(error: any): { userMessage: string; technicalDetails: string } {
  const errorMessage = error?.message || String(error);

  if (errorMessage.includes('429') || errorMessage.includes('Resource exhausted')) {
    return {
      userMessage: 'El servicio de IA está experimentando un alto volumen de solicitudes. Por favor, espera unos segundos e intenta nuevamente.',
      technicalDetails: 'Error 429: Rate limit excedido'
    };
  }

  if (errorMessage.includes('401') || errorMessage.includes('key')) {
    return {
      userMessage: 'Error de autenticación con el servicio de IA. Verifica la configuración de la API key.',
      technicalDetails: 'Error 401: API key inválida o no configurada'
    };
  }

  if (errorMessage.includes('403')) {
    return {
      userMessage: 'No tienes permisos para acceder al servicio de IA. Verifica tu API key y los permisos de la cuenta.',
      technicalDetails: 'Error 403: Acceso denegado'
    };
  }

  if (errorMessage.includes('500') || errorMessage.includes('Internal Server Error')) {
    return {
      userMessage: 'El servicio de IA está experimentando problemas técnicos. Por favor, intenta nuevamente en unos minutos.',
      technicalDetails: 'Error 500: Error interno del servidor de IA'
    };
  }

  return {
    userMessage: 'Ocurrió un error al procesar tu solicitud. Por favor, intenta nuevamente.',
    technicalDetails: errorMessage.substring(0, 200)
  };
}

async function resolveImageUrls(ctx: ProxyContext, apiBody: any): Promise<void> {
  if (!apiBody || !apiBody.contents) return;

  for (const content of apiBody.contents) {
    if (!content.parts) continue;

    // Filtramos y transformamos las partes
    const resolvedParts = [];

    for (const part of content.parts) {
      if (part.image_url) {
        const url = part.image_url;
        try {
          console.log(`[PROXY] Resolviendo imagen: ${url}`);
          const res = await ctx.fetch(url);

          if (!res.ok) {
            console.error(`[PROXY] Error descarga (${res.status}): ${url}`);
            continue; // Si falla, no incluimos esta parte para no romper el JSON
          }

          let buffer;
          if (typeof (res as any).buffer === 'function') {
            buffer = await (res as any).buffer();
          } else {
            const arrayBuffer = await res.arrayBuffer();
            buffer = Buffer.from(arrayBuffer);
          }

          const mimeType = res.headers.get('content-type') || 'image/jpeg';
          const base64 = buffer.toString('base64');

          resolvedParts.push({
            inline_data: {
              mime_type: mimeType,
              data: base64
            }
          });
        } catch (e) {
          console.error(`[PROXY] Error procesando URL:`, e);
        }
      } else {
        // Mantener partes de texto originales
        resolvedParts.push(part);
      }
    }
    content.parts = resolvedParts;
  }
}

async function handler(
  ctx: ProxyContext,
  request: VercelRequest,
  response: VercelResponse
) {
  if (request.method !== 'POST') {
    return response.status(405).json({
      error: 'Método no permitido. Solo se aceptan peticiones POST.',
      userMessage: 'Método no permitido'
    });
  }

  try {
    const apiKey = ctx.env('GEMINI_API_KEY');

    if (!apiKey) {
      console.error('[ERROR] GEMINI_API_KEY no configurada');
      return response.status(500).json({
        error: 'GEMINI_API_KEY not configured',
        userMessage: 'La API key de Gemini no está configurada. Contacta al administrador.',
        technicalDetails: 'Variable de entorno GEMINI_API_KEY no encontrada'
      });
    }

    // Extract payload similar to local server logic
    const { payload, action } = request.body;
    // Extract contents/config from either payload wrapper (frontend service) or direct body
    let apiBody;

    if (payload) {
      apiBody = payload;
      console.log(`[INFO] Procesando acción: ${action || 'no especificada'}`);
    } else {
      apiBody = request.body;
    }

    // Basic validation
    if (!apiBody.contents || !apiBody.generationConfig) {
      return response.status(400).json({
        error: 'Bad Request',
        userMessage: 'La solicitud no contiene los datos necesarios (contents y generationConfig).',
        technicalDetails: 'Missing required fields: contents or generationConfig'
      });
    }

    // RESOLVER URLs ANTES DE LLAMAR A GEMINI
    await resolveImageUrls(ctx, apiBody);

    const result = await callGeminiRestWithRetry(
      ctx,
      apiKey,
      apiBody
    );

    return response.status(200).json(result);

  } catch (error: any) {
    console.error('[ERROR] Gemini API error:', error);

    const { userMessage, technicalDetails } = getErrorMessage(error);

    return response.status(500).json({
      error: userMessage,
      userMessage: userMessage,
      technicalDetails: technicalDetails,
      timestamp: new Date().toISOString()
    });
  }
}

/** Handler del proxy con sus dependencias (cada instancia lleva su propio turno entre peticiones). */
export function createGeminiProxy(deps: GeminiProxyDeps = nodeDeps) {
  const ctx: ProxyContext = { ...deps, lastRequestTime: 0 };
  return (request: VercelRequest, response: VercelResponse) => handler(ctx, request, response);
}

// Solo usuarios con sesión de la app pueden gastar la API key del proveedor.
export default withSession(createGeminiProxy(), getAuthenticatedUser);
