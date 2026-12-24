/** Conexión de GitHub del usuario para leer y escribir repositorios (Configuración → GitHub), en Supabase. */
import { ApiError, getSupabaseClients } from '../../_session';
import type { GithubReposConnectionGateway, GithubReposConnectionSecret } from '../../_core/ports';

/**
 * Token de la conexión de GitHub del usuario (la misma que usa el agente de código). La automatización
 * escribe con él; si no hay, se usa GITHUB_TOKEN del entorno.
 */
export async function getUserGithubToken(userId: string): Promise<{ token?: string; owner?: string; hint?: string }> {
  try {
    const { adminClient } = getSupabaseClients();
    const { data, error } = await adminClient.rpc('github_repos_get_connection_secret', { p_user_id: userId });
    if (error) return {};
    const row = (Array.isArray(data) ? data[0] : data) as {
      token?: string;
      owner?: string;
      token_hint?: string;
      enabled?: boolean;
    } | null;
    if (!row?.token || row.enabled === false) return {};
    return { token: String(row.token).trim(), owner: row.owner, hint: row.token_hint };
  } catch {
    return {};
  }
}

async function findWithSecret(userId: string): Promise<GithubReposConnectionSecret | null> {
  const { adminClient } = getSupabaseClients();
  const { data, error } = await adminClient.rpc('github_repos_get_connection_secret', { p_user_id: userId });
  if (error) {
    console.error('[GITHUB_REPOS][GET_SECRET]', error.code, error.message, error.details, error.hint);
    throw new ApiError(
      500,
      `No se pudo consultar la conexión de GitHub en la BD: ${error.message || error.code}${error.hint ? ` (${error.hint})` : ''}.`,
    );
  }
  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

export const githubReposConnections: GithubReposConnectionGateway = {
  findWithSecret,

  async save(userId, input) {
    const { adminClient } = getSupabaseClients();
    const { data, error } = await adminClient.rpc('github_repos_upsert_connection', {
      p_user_id: userId,
      p_owner: input.owner,
      p_repo_filter: input.repoFilter,
      p_enabled: input.enabled,
      p_token: input.token,
      p_status: input.status,
    });
    if (error) {
      console.error('[GITHUB_REPOS][UPSERT]', error.code, error.message, error.details, error.hint);
      throw new ApiError(
        500,
        `No se pudo guardar la conexión de GitHub en la BD: ${error.message || error.code}${error.hint ? ` (${error.hint})` : ''}.`,
      );
    }
    const row = Array.isArray(data) ? data[0] : data;
    return row || null;
  },

  async markExpired(userId) {
    try {
      const { adminClient } = getSupabaseClients();
      await adminClient.rpc('github_repos_update_connection_status', { p_user_id: userId, p_status: 'expired' });
    } catch {
      // Marcar como vencida es informativo: no debe ocultar el error original.
    }
  },

  async remove(userId) {
    const { adminClient } = getSupabaseClients();
    const { error } = await adminClient.rpc('github_repos_disconnect_connection', { p_user_id: userId });
    if (error) throw new ApiError(500, 'No se pudo desconectar GitHub.');
  },
};
