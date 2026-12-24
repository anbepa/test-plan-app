import { createClient, SupabaseClient } from '@supabase/supabase-js';

/** Sesión de la app, clientes de Supabase y errores con código HTTP: comunes a todas las integraciones. */

export interface AuthenticatedUser {
  id: string;
  email?: string;
  /** Datos del propio usuario guardados en Supabase Auth (preferencias). */
  metadata?: Record<string, unknown>;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly debug: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Con nombre dinámico: webpack (bundle de pruebas) no sustituye la variable al compilar, como sí hace con NODE_ENV. */
function optionalEnv(name: string): string | undefined {
  return process.env[name];
}

function requiredEnv(name: string): string {
  const value = optionalEnv(name);
  if (!value || !value.trim()) {
    throw new Error(`Variable de entorno faltante: ${name}`);
  }
  return value;
}

export function getSupabaseClients(): { authClient: SupabaseClient; adminClient: SupabaseClient } {
  const supabaseUrl = requiredEnv('SUPABASE_URL');
  const anonKey = process.env['SUPABASE_ANON_KEY'] || process.env['SUPABASE_KEY'] || requiredEnv('SUPABASE_ANON_KEY');
  const serviceRoleKey =
    process.env['SUPABASE_SERVICE_ROLE_KEY'] ||
    process.env['SUPABASE_SERVICE_KEY'] ||
    requiredEnv('SUPABASE_SERVICE_ROLE_KEY');

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  return { authClient, adminClient };
}

export function getAuthTokenFromRequest(headers: Record<string, string | string[] | undefined>): string {
  const authorization = headers['authorization'];
  const rawValue = Array.isArray(authorization) ? authorization[0] : authorization;
  if (!rawValue) {
    throw new ApiError(401, 'No autorizado. Inicia sesión nuevamente.');
  }
  const [type, token] = rawValue.split(' ');
  if (type?.toLowerCase() !== 'bearer' || !token) {
    throw new ApiError(401, 'Token de autorización inválido.');
  }
  return token.trim();
}

export async function getAuthenticatedUser(
  headers: Record<string, string | string[] | undefined>,
): Promise<AuthenticatedUser> {
  const token = getAuthTokenFromRequest(headers);
  const { authClient } = getSupabaseClients();
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data.user) {
    throw new ApiError(401, 'Sesión inválida o expirada. Inicia sesión nuevamente.');
  }
  return { id: data.user.id, email: data.user.email, metadata: data.user.user_metadata };
}

export function toErrorResponse(error: unknown): {
  status: number;
  body: { message: string; debug?: Record<string, unknown> };
} {
  if (error instanceof ApiError) {
    const body: { message: string; debug?: Record<string, unknown> } = { message: error.message };
    if (optionalEnv('NODE_ENV') !== 'production' && error.debug) {
      body.debug = error.debug;
    }
    return { status: error.status, body };
  }
  return { status: 500, body: { message: 'Error interno del servidor.' } };
}
