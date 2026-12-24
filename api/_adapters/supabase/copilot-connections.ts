/** Conexión de GitHub Models (Copilot) guardada en Supabase (el token queda en su bóveda). */
import { ApiError, getSupabaseClients } from '../../_session';
import type {
  ConnectionStatus,
  CopilotConnection,
  CopilotConnectionChanges,
  CopilotConnectionGateway,
  CopilotConnectionSecret,
} from '../../_core/ports';

export async function getGithubConnection(userId: string): Promise<CopilotConnection | null> {
  const { adminClient } = getSupabaseClients();
  const { data, error } = await adminClient.rpc('github_models_get_connection', { p_user_id: userId });
  if (error) throw new ApiError(500, 'Error al consultar la conexión de GitHub Models.');
  const row = Array.isArray(data) ? data[0] : data;
  return (row as CopilotConnection) || null;
}

export async function getGithubConnectionWithSecret(userId: string): Promise<CopilotConnectionSecret | null> {
  const { adminClient } = getSupabaseClients();
  const { data, error } = await adminClient.rpc('github_models_get_connection_secret', { p_user_id: userId });
  if (error) throw new ApiError(500, 'Error al consultar el secreto de GitHub Models.');
  const row = Array.isArray(data) ? data[0] : data;
  return (row as CopilotConnectionSecret) || null;
}

export async function upsertGithubConnection(
  userId: string,
  opts: CopilotConnectionChanges = {},
): Promise<CopilotConnection> {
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
  return row as CopilotConnection;
}

export async function updateGithubConnectionStatus(userId: string, status: ConnectionStatus): Promise<void> {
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

export const copilotConnections: CopilotConnectionGateway = {
  find: getGithubConnection,
  findWithSecret: getGithubConnectionWithSecret,
  save: upsertGithubConnection,
  updateStatus: updateGithubConnectionStatus,
  remove: disconnectGithubConnection,
};
