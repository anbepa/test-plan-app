/** Forma de los errores de HttpClient, Supabase y los propios (`code` + `message`). */
export interface ApiErrorLike {
  status?: number;
  code?: string;
  name?: string;
  message?: string;
  details?: string;
  /** Cuerpo de la respuesta: el backend devuelve `{ message }` o `{ error }`. */
  error?: { message?: string; error?: string } | null;
}

/** Error capturado (`catch`) visto con sus campos habituales; nunca es `null`. */
export function asApiError(error: unknown): ApiErrorLike {
  return (error ?? {}) as ApiErrorLike;
}

/**
 * Mensaje de un error capturado (`catch`), sea un `Error` o un objeto con `message`
 * (como los errores de Supabase o de HttpClient). `undefined` si no tiene mensaje.
 */
export function errorMessage(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    return message == null ? undefined : String(message);
  }
  return undefined;
}
