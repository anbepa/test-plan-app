/** Único lugar que escribe errores en la consola. Más adelante puede enviarlos a un servicio de monitoreo. */
export function logError(message: string, ...detail: unknown[]): void {
  console.error(message, ...detail);
}

/** Aviso de algo que falló sin afectar al usuario (hay respaldo o se reintenta). */
export function logWarning(message: string, ...detail: unknown[]): void {
  console.warn(message, ...detail);
}
