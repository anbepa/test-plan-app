/**
 * Traduce los errores de DeepSeek a un mensaje que el usuario entienda.
 * Módulo puro (sin red) para poder probarlo.
 */

export interface AiProviderError {
  /** Código HTTP que se devuelve a la app. */
  status: number;
  userMessage: string;
  technicalDetails: string;
}

/** Causa conocida del error, o `null` si no se reconoce. `details` es el cuerpo o mensaje del proveedor. */
export function knownAiError(status: number | undefined, details: string): AiProviderError | null {
  if (status === 402 || /insufficient[ _]balance/i.test(details)) {
    return {
      status: 402,
      userMessage: 'La cuenta de DeepSeek no tiene saldo. Recárgala para volver a usar la IA.',
      technicalDetails: 'Error 402: Insufficient Balance',
    };
  }
  if (status === 429 || details.includes('429')) {
    return {
      status: 500,
      userMessage: 'El servicio de DeepSeek está ocupado. Por favor, espera unos segundos.',
      technicalDetails: 'Error 429: Rate limit excedido',
    };
  }
  if (status === 401 || details.includes('401')) {
    return {
      status: 500,
      userMessage: 'Error de autenticación con DeepSeek. Verifica la API Key.',
      technicalDetails: 'Error 401: Unauthorized',
    };
  }
  return null;
}

/** Igual que `knownAiError`, con un mensaje genérico para lo que no se reconoce. */
export function describeAiError(error: unknown): AiProviderError {
  const { status, message } = (error ?? {}) as { status?: number; message?: string };
  const details = message || String(error);
  return (
    knownAiError(status, details) ?? {
      status: 500,
      userMessage: 'Ocurrió un error al procesar tu solicitud con DeepSeek.',
      technicalDetails: details.substring(0, 200),
    }
  );
}
