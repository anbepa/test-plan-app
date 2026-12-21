/**
 * Error de acceso a datos, independiente del proveedor (hoy Supabase, mañana el BFF).
 * Conserva `code`, `details` y `hint` para que los mensajes que ve el usuario no cambien.
 */
export class DataError extends Error {
  readonly code: string;
  readonly details?: string;
  readonly hint?: string;

  constructor(code: string, message: string, options: { cause?: unknown; details?: string; hint?: string } = {}) {
    super(message, { cause: options.cause });
    this.name = 'DataError';
    this.code = code;
    this.details = options.details;
    this.hint = options.hint;
  }
}

interface ProviderErrorLike {
  code?: unknown;
  message?: unknown;
  details?: unknown;
  hint?: unknown;
  name?: unknown;
}

/** Resultado sin excepción: `error` es `null` si todo salió bien. */
export interface DataResult<T> {
  data: T | null;
  error: DataError | null;
}

const asText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : value == null ? undefined : String(value);

/** Convierte cualquier error del proveedor en `DataError` (si ya lo es, lo devuelve igual). */
export function toDataError(error: unknown): DataError {
  if (error instanceof DataError) return error;
  const e = (error ?? {}) as ProviderErrorLike;
  const message = asText(e.message) ?? (error instanceof Error ? error.message : asText(error) ?? 'Error de datos');
  const result = new DataError(asText(e.code) ?? '', message, {
    cause: error,
    details: asText(e.details),
    hint: asText(e.hint),
  });
  // Se conserva el nombre original (p. ej. `TypeError`, `AbortError`): lo usan los reintentos por red.
  if (typeof e.name === 'string' && e.name) result.name = e.name;
  return result;
}

/** `{ data, error }` del proveedor → `DataResult` con `DataError`. */
export function toDataResult<T>(result: { data: unknown; error: unknown }): DataResult<T> {
  return { data: (result.data ?? null) as T | null, error: result.error ? toDataError(result.error) : null };
}

/** Lanza `DataError` si hay error (patrón `{ data, error }` del proveedor). */
export function throwIfDataError(error: unknown): void {
  if (error) throw toDataError(error);
}
