import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from './_core/errors';
import type { AuthenticatedUser } from './_core/ports';

/** Sesión de la app y clientes de Supabase: comunes a todas las integraciones. */

export { ApiError } from './_core/errors';
export type { AuthenticatedUser } from './_core/ports';
export { toErrorResponse } from './_endpoint';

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

const CLIENT_OPTIONS = { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } };

/** Cliente con la llave pública: solo valida la sesión del usuario. */
function getAuthClient(): SupabaseClient {
  const anonKey = optionalEnv('SUPABASE_ANON_KEY') || optionalEnv('SUPABASE_KEY') || requiredEnv('SUPABASE_ANON_KEY');
  return createClient(requiredEnv('SUPABASE_URL'), anonKey, CLIENT_OPTIONS);
}

/** Cliente con la llave de servicio: conexiones, secretos y archivos. */
function getAdminClient(): SupabaseClient {
  const serviceRoleKey =
    optionalEnv('SUPABASE_SERVICE_ROLE_KEY') ||
    optionalEnv('SUPABASE_SERVICE_KEY') ||
    requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  return createClient(requiredEnv('SUPABASE_URL'), serviceRoleKey, CLIENT_OPTIONS);
}

export function getSupabaseClients(): { authClient: SupabaseClient; adminClient: SupabaseClient } {
  return { authClient: getAuthClient(), adminClient: getAdminClient() };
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
  const { data, error } = await getAuthClient().auth.getUser(token);
  if (error || !data.user) {
    throw new ApiError(401, 'Sesión inválida o expirada. Inicia sesión nuevamente.');
  }
  return { id: data.user.id, email: data.user.email, metadata: data.user.user_metadata };
}
