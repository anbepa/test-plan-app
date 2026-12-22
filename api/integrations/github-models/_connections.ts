/** Sesión de la app y conexión de GitHub Models guardada en la base de datos. */
import { ApiError, getSupabaseClients } from '../../_session';

// ============================================================================
// GitHub Models (Copilot) — Shared helpers (Vercel serverless).
// Mismo patrón que api/integrations/azure-devops/shared.ts:
//   - getAuthenticatedUser: valida el Bearer de Supabase -> user_id
//   - RPCs vía adminClient (service role) contra github_models_* del .sql
//   - Device Flow OAuth de GitHub + validación contra la API de GitHub/Copilot
// ============================================================================

export interface GithubConnectionRecord {
  id: string;
  user_id: string;
  enabled: boolean;
  selected_model: string | null;
  status: 'connected' | 'invalid' | 'expired' | 'disconnected';
  token_hint: string;
  last_validated_at: string | null;
  updated_at: string | null;
}

export interface GithubSecretRecord extends GithubConnectionRecord {
  token: string;
  secret_id: string;
}

export function maskTokenHint(token: string): string {
  const lastFour = (token || '').slice(-4).toUpperCase();
  return `••••${lastFour || '----'}`;
}

// ---------------------------------------------------------------------------
// RPCs de Supabase
// ---------------------------------------------------------------------------
export async function getGithubConnection(userId: string): Promise<GithubConnectionRecord | null> {
  const { adminClient } = getSupabaseClients();
  const { data, error } = await adminClient.rpc('github_models_get_connection', { p_user_id: userId });
  if (error) throw new ApiError(500, 'Error al consultar la conexión de GitHub Models.');
  const row = Array.isArray(data) ? data[0] : data;
  return (row as GithubConnectionRecord) || null;
}

export async function getGithubConnectionWithSecret(userId: string): Promise<GithubSecretRecord | null> {
  const { adminClient } = getSupabaseClients();
  const { data, error } = await adminClient.rpc('github_models_get_connection_secret', { p_user_id: userId });
  if (error) throw new ApiError(500, 'Error al consultar el secreto de GitHub Models.');
  const row = Array.isArray(data) ? data[0] : data;
  return (row as GithubSecretRecord) || null;
}

export async function upsertGithubConnection(
  userId: string,
  opts: { token?: string | null; enabled?: boolean | null; selectedModel?: string | null; status?: string | null } = {},
): Promise<GithubConnectionRecord> {
  const { adminClient } = getSupabaseClients();
  const { data, error } = await adminClient.rpc('github_models_upsert_connection', {
    p_user_id: userId,
    p_token: opts.token ?? null,
    p_enabled: opts.enabled ?? null,
    p_selected_model: opts.selectedModel ?? null,
    p_status: opts.status ?? 'connected',
  });

  if (error) {
    console.error('[GITHUB_MODELS][UPSERT_CONNECTION][RPC_ERROR]', {
      code: error.code,
      message: error.message,
      details: error.details,
      hint: error.hint,
    });
    throw new ApiError(500, 'Error al crear o actualizar la conexión de GitHub Models.', {
      source: 'supabase-rpc:github_models_upsert_connection',
      code: error.code,
      details: error.details,
      hint: error.hint,
      message: error.message,
    });
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id) throw new ApiError(500, 'No se pudo guardar la conexión de GitHub Models.');
  return row as GithubConnectionRecord;
}

export async function updateGithubConnectionStatus(userId: string, status: string): Promise<void> {
  const { adminClient } = getSupabaseClients();
  const { error } = await adminClient.rpc('github_models_update_connection_status', {
    p_user_id: userId,
    p_status: status,
  });
  if (error) throw new ApiError(500, 'No se pudo actualizar el estado de la conexión de GitHub Models.');
}

export async function disconnectGithubConnection(userId: string): Promise<void> {
  const { adminClient } = getSupabaseClients();
  const { error } = await adminClient.rpc('github_models_disconnect_connection', { p_user_id: userId });
  if (error) throw new ApiError(500, 'No se pudo eliminar la conexión de GitHub Models.');
}

export function toConnectionView(row: GithubConnectionRecord | null, fallbackHint?: string) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    enabled: !!row.enabled,
    selectedModel: row.selected_model || null,
    tokenHint: row.token_hint || fallbackHint || '',
    lastValidatedAt: row.last_validated_at || null,
    updatedAt: row.updated_at || null,
  };
}
