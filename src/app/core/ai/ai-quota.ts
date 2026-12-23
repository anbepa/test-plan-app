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
