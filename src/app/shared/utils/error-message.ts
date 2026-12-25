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

/**
 * Causa que el servidor de IA explica para el usuario (p. ej. "no tiene saldo").
 * `undefined` si el error no la trae.
 */
export function aiUserMessage(error: unknown): string | undefined {
  const source = (error ?? {}) as { userMessage?: string; error?: { userMessage?: string } | null };
  return source.userMessage || source.error?.userMessage || undefined;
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

/**
 * Texto que se le muestra al usuario: primero lo que explica el servidor, después el mensaje del
 * propio error y, si no hay nada útil, `fallback`. El texto técnico de HttpClient no se muestra.
 */
export function describeError(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error;
  const { name, message, error: body } = asApiError(error);
  const own = name === 'HttpErrorResponse' ? undefined : message;
  return aiUserMessage(error) || body?.message || body?.error || own || fallback;
}
