import { isHttpError, isRateLimit, isServerError } from './_ai-retry';

export interface GeminiErrorMessage {
  userMessage: string;
  technicalDetails: string;
}

/** Gemini rechaza una clave inválida con 400 y lo dice en el texto; sin código, basta con que lo nombre. */
function isInvalidKey(error: unknown): boolean {
  const { status, message } = (error ?? {}) as { status?: number; message?: string };
  const details = message || String(error);
  if (status === 400) return /api[ _]key/i.test(details);
  return isHttpError(error, 401, ['key']);
}

/** Traduce los errores de Gemini a un mensaje que el usuario entienda (misma regla que `_ai-errors.ts`). */
export function describeGeminiError(error: unknown): GeminiErrorMessage {
  if (isRateLimit(error)) {
    return {
      userMessage:
        'El servicio de IA está experimentando un alto volumen de solicitudes. Por favor, espera unos segundos e intenta nuevamente.',
      technicalDetails: 'Error 429: Rate limit excedido',
    };
  }
  if (isInvalidKey(error)) {
    return {
      userMessage: 'Error de autenticación con el servicio de IA. Verifica la configuración de la API key.',
      technicalDetails: 'Error 401: API key inválida o no configurada',
    };
  }
  if (isHttpError(error, 403)) {
    return {
      userMessage:
        'No tienes permisos para acceder al servicio de IA. Verifica tu API key y los permisos de la cuenta.',
      technicalDetails: 'Error 403: Acceso denegado',
    };
  }
  if (isServerError(error)) {
    return {
      userMessage:
        'El servicio de IA está experimentando problemas técnicos. Por favor, intenta nuevamente en unos minutos.',
      technicalDetails: 'Error 500: Error interno del servidor de IA',
    };
  }
  return {
    userMessage: 'Ocurrió un error al procesar tu solicitud. Por favor, intenta nuevamente.',
    technicalDetails: ((error as { message?: string })?.message || String(error)).substring(0, 200),
  };
}
