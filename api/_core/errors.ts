/** Error con código HTTP. No depende de Vercel ni de la base de datos. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly debug: Record<string, unknown> | null = null,
    /** Cuerpo exacto, para las rutas que no responden `{ message }`. */
    public readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Error de las rutas que responden `{ error }` (a veces con `code`) en vez de `{ message }`. */
export const legacyError = (status: number, error: string, extra: Record<string, unknown> = {}) =>
  new ApiError(status, error, null, { error, ...extra });
