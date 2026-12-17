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
