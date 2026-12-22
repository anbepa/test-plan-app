import nodeFetch from 'node-fetch';

/**
 * Turno entre peticiones y reintentos de los proxies de IA (`deepseek-proxy` y `gemini-proxy`).
 * Cada proxy pone sus tiempos.
 */

/** Red, entorno y reloj del proxy: se inyectan para probarlo sin red ni esperas reales. */
export interface AiProxyDeps {
  fetch: (url: string, init?: any) => Promise<any>;
  env: (name: string) => string | undefined;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export const nodeDeps: AiProxyDeps = {
  fetch: (url, init) => nodeFetch(url, init),
  env: (name) => process.env[name],
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

export interface RetryPolicy {
  /** Nombre del proveedor en los registros. */
  provider: string;
  /** Tiempo mínimo entre dos peticiones al proveedor. */
  minIntervalMs: number;
  /** Base de la espera tras un 429: base × 2^intento. */
  rateLimitBackoffMs: number;
  /** Base de la espera tras un 500: base × 2^intento. */
  serverErrorBackoffMs: number;
  maxAttempts: number;
}

/** Lanza la respuesta de error del proveedor con su código HTTP. */
export async function readProviderJson(response: any): Promise<any> {
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(JSON.stringify(data)), { status: response.status });
  return data;
}

/** ¿El error es de este código? El texto solo cuenta si no hay código: puede traer un "429" dentro de un id. */
export function isHttpError(error: unknown, code: number, texts: string[] = []): boolean {
  const { status, message } = (error ?? {}) as { status?: number; message?: string };
  if (status) return status === code;
  const details = message || String(error);
  return [String(code), ...texts].some((text) => details.includes(text));
}

export const isRateLimit = (error: unknown): boolean =>
  isHttpError(error, 429, ['Resource exhausted', 'Too Many Requests']);
export const isServerError = (error: unknown): boolean => isHttpError(error, 500, ['Internal Server Error']);

/** Ejecuta las peticiones de un proxy de a una por turno y reintenta solo los errores 429 y 500. */
export function createRetrier({ sleep, now }: AiProxyDeps, policy: RetryPolicy) {
  let lastRequestTime = 0;

  async function waitForTurn(): Promise<void> {
    const wait = policy.minIntervalMs - (now() - lastRequestTime);
    if (wait > 0) {
      console.log(`[Rate Limiting] Esperando ${wait}ms antes de la siguiente petición (${policy.provider})`);
      await sleep(wait);
    }
    lastRequestTime = now();
  }

  /** Espera antes del siguiente intento, o `null` si no se debe reintentar. */
  function backoff(error: unknown, attempt: number): number | null {
    if (attempt >= policy.maxAttempts) return null;
    if (isRateLimit(error)) return 2 ** attempt * policy.rateLimitBackoffMs;
    if (isServerError(error)) return 2 ** attempt * policy.serverErrorBackoffMs;
    return null;
  }

  return async function run<T>(request: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        await waitForTurn();
        console.log(`[API] Llamando a ${policy.provider} (intento ${attempt}/${policy.maxAttempts})`);
        return await request();
      } catch (error) {
        const wait = backoff(error, attempt);
        if (wait === null) throw error;
        console.log(`[WARNING] ${policy.provider} respondió con error. Reintentando en ${wait}ms`);
        await sleep(wait);
      }
    }
  };
}
