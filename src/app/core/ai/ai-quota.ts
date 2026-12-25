/**
 * Límite de uso del proveedor de IA (HTTP 429). Insistir no ayuda: cada intento vuelve a fallar y puede
 * gastar más cupo, así que se corta la pregunta y se le explica al usuario.
 */
export class AiQuotaError extends Error {
  override readonly name = 'AiQuotaError';
  readonly status = 429;

  constructor(detail?: string) {
    const cause = (detail || 'Se alcanzó el límite de uso del proveedor de IA. Intenta más tarde.').trim();
    super(`${cause} También puedes elegir otro proveedor en Configuración.`);
  }
}

export function isQuotaError(error: unknown): boolean {
  return Number((error as { status?: unknown } | null | undefined)?.status) === 429;
}

/** Mensaje para un error del servidor que llegó sin explicación (p. ej. el 504 de Vercel, que es HTML). */
export function httpErrorText(status: number): string {
  if (status === 502 || status === 503 || status === 504) {
    return 'La IA tardó demasiado o no está disponible. Intenta de nuevo; si sigue, baja el esfuerzo o elige otro modelo.';
  }
  return `El servidor respondió con un error (HTTP ${status}). Intenta de nuevo.`;
}
