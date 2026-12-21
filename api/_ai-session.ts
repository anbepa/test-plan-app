/**
 * Exige sesión de la app en los proxies de IA (`/api/deepseek-proxy`, `/api/gemini-proxy`).
 * Módulo puro (sin Supabase ni `node-fetch`): la validación del token se inyecta
 * (`getAuthenticatedUser` en producción) para poder probarlo sin red.
 */

type Headers = Record<string, string | string[] | undefined>;

interface ProxyRequest {
  method?: string;
  headers: Headers;
}

interface ProxyResponse {
  status(code: number): { json(body: unknown): unknown };
}

export type Authenticate = (headers: Headers) => Promise<unknown>;

export const SESSION_REQUIRED_BODY = {
  error: 'Unauthorized',
  userMessage: 'Sesión inválida o expirada. Inicia sesión nuevamente.',
} as const;

export const SESSION_CHECK_FAILED_BODY = {
  error: 'Internal Server Error',
  userMessage: 'No se pudo validar la sesión. Intenta nuevamente.',
} as const;

const hasAuthorization = (headers: Headers): boolean => {
  const value = headers['authorization'];
  return Array.isArray(value) ? value.some(Boolean) : Boolean(value);
};

const isUnauthorized = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 401;

/**
 * Envuelve el handler del proxy: solo las peticiones `POST` llegan al proveedor
 * de IA, y solo con una sesión válida. Los demás métodos (p. ej. `OPTIONS`) pasan
 * sin validar para que el handler responda como siempre.
 */
export function withSession<Req extends ProxyRequest, Res extends ProxyResponse>(
  handler: (request: Req, response: Res) => unknown,
  authenticate: Authenticate,
): (request: Req, response: Res) => Promise<unknown> {
  return async (request, response) => {
    if (request.method !== 'POST') return handler(request, response);

    if (!hasAuthorization(request.headers)) {
      return response.status(401).json(SESSION_REQUIRED_BODY);
    }
    try {
      await authenticate(request.headers);
    } catch (error) {
      if (isUnauthorized(error)) return response.status(401).json(SESSION_REQUIRED_BODY);
      console.error('[AUTH] No se pudo validar la sesión:', error instanceof Error ? error.message : error);
      return response.status(500).json(SESSION_CHECK_FAILED_BODY);
    }
    return handler(request, response);
  };
}
