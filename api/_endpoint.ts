/** Lo común de las rutas: elige por método, responde en JSON y convierte los errores. */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { ApiError } from './_core/errors';

type Action = (req: VercelRequest) => Promise<unknown>;

/** Respuesta con un código distinto de 200 (por ejemplo 201 o 202). */
export class Reply {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {}
}

export function endpoint(actions: Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', Action>>) {
  return async (req: VercelRequest, res: VercelResponse): Promise<void> => {
    try {
      const action = actions[req.method as keyof typeof actions];
      if (!action) throw new ApiError(405, 'Método no permitido.');
      const result = await action(req);
      if (result instanceof Reply) res.status(result.status).json(result.body);
      else res.status(200).json(result ?? null);
    } catch (error: unknown) {
      const { status, body } = toErrorResponse(error);
      res.status(status).json(body);
    }
  };
}

/** Parámetro de la URL como texto; vacío si no viene. */
export function queryText(req: VercelRequest, name: string): string {
  const value = req.query[name];
  return typeof value === 'string' ? value.trim() : '';
}

/** Parámetro de la URL tal como llega (sin recortar); `null` si no viene. */
export function queryParam(req: VercelRequest, name: string): string | null {
  const value = req.query[name];
  return typeof value === 'string' ? value : null;
}

/** Con nombre dinámico: la compilación de las pruebas reemplaza NODE_ENV si va escrito directo. */
const env = (name: string): string | undefined => process.env[name];

export function toErrorResponse(error: unknown): { status: number; body: Record<string, unknown> } {
  if (!(error instanceof ApiError)) return { status: 500, body: { message: 'Error interno del servidor.' } };
  if (error.body) return { status: error.status, body: error.body };
  const showDebug = env('NODE_ENV') !== 'production' && error.debug;
  return { status: error.status, body: { message: error.message, ...(showDebug ? { debug: error.debug } : {}) } };
}
