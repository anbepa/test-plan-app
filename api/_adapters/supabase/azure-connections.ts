/** Conexiones de Azure DevOps guardadas en Supabase (el token queda en su bóveda). */
import { ApiError, getSupabaseClients } from '../../_session';
import type {
  AzureConnection,
  AzureConnectionGateway,
  AzureConnectionSecret,
  ConnectionStatus,
} from '../../_core/ports';

export async function upsertAzureConnection(
  userId: string,
  organization: string,
  personalAccessToken: string,
  status: ConnectionStatus = 'connected',
): Promise<AzureConnection> {
  const { adminClient } = getSupabaseClients();

  const { data, error } = await adminClient.rpc('azure_upsert_connection', {
    p_user_id: userId,
    p_organization: organization,
    p_personal_access_token: personalAccessToken,
    p_status: status,
  });

  if (error) {
    console.error('[AZURE][UPSERT_CONNECTION][RPC_ERROR]', {
      code: error.code,
      message: error.message,
      details: error.details,
      hint: error.hint,
    });
    throw new ApiError(500, 'Error al crear o actualizar el secreto de Azure DevOps.', {
      source: 'supabase-rpc:azure_upsert_connection',
      code: error.code,
      details: error.details,
      hint: error.hint,
      message: error.message,
    });
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id) {
    throw new ApiError(500, 'No se pudo guardar la conexión de Azure DevOps.');
  }

  return row as AzureConnection;
}

export async function getAzureConnection(
  userId: string,
  organization?: string | null,
): Promise<AzureConnection | null> {
  const { adminClient } = getSupabaseClients();

  const { data, error } = await adminClient.rpc('azure_get_connection', {
    p_user_id: userId,
    p_organization: organization || null,
  });

  if (error) {
    throw new ApiError(500, 'Error al consultar la conexión de Azure DevOps.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

export async function getAzureConnectionWithSecret(
  userId: string,
  organization?: string | null,
): Promise<AzureConnectionSecret | null> {
  const { adminClient } = getSupabaseClients();

  const { data, error } = await adminClient.rpc('azure_get_connection_secret', {
    p_user_id: userId,
    p_organization: organization || null,
  });

  if (error) {
    throw new ApiError(500, 'Error al consultar el secreto de Azure DevOps.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

export async function updateAzureConnectionStatus(
  userId: string,
  organization: string,
  status: ConnectionStatus,
): Promise<void> {
  const { adminClient } = getSupabaseClients();

  const { error } = await adminClient.rpc('azure_update_connection_status', {
    p_user_id: userId,
    p_organization: organization,
    p_status: status,
  });

  if (error) {
    throw new ApiError(500, 'No se pudo actualizar el estado de la conexión.');
  }
}

export async function disconnectAzureConnection(userId: string, organization: string): Promise<void> {
  const { adminClient } = getSupabaseClients();

  const { error } = await adminClient.rpc('azure_disconnect_connection', {
    p_user_id: userId,
    p_organization: organization,
  });

  if (error) {
    throw new ApiError(500, 'No se pudo eliminar la conexión de Azure DevOps.');
  }
}

export const azureConnections: AzureConnectionGateway = {
  find: getAzureConnection,
  findWithSecret: getAzureConnectionWithSecret,
  save: (userId, organization, token) => upsertAzureConnection(userId, organization, token, 'connected'),
  updateStatus: updateAzureConnectionStatus,
  remove: disconnectAzureConnection,
};
