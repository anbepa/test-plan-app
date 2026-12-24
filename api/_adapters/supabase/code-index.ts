/** Índice de código de los repos de GitHub (esquema `code_index`, solo llave de servicio) en Supabase. */
import { ApiError, getSupabaseClients } from '../../_session';
import type { CodeIndexGateway, CodeIndexMatch, CodeIndexRepoStatus } from '../../_core/ports';

async function rpc(name: string, params: Record<string, unknown>): Promise<unknown> {
  const { adminClient } = getSupabaseClients();
  const { data, error } = await adminClient.rpc(name, params);
  if (error) throw new ApiError(500, `Índice de código: ${error.message}`);
  return data;
}

export const codeIndexStore: CodeIndexGateway = {
  async insertLines(owner, repo, runId, lines) {
    await rpc('code_index_insert_lines', { p_owner: owner, p_repo: repo, p_run_id: runId, p_lines: lines });
  },

  async finishRepo(owner, repo, branch, runId, headSha, lines) {
    await rpc('code_index_finish_repo', {
      p_owner: owner,
      p_repo: repo,
      p_branch: branch,
      p_run_id: runId,
      p_head_sha: headSha,
      p_lines: lines,
    });
  },

  async status(owner, prefixes) {
    return (await rpc('code_index_status', { p_owner: owner, p_prefixes: prefixes })) as CodeIndexRepoStatus[];
  },

  async search(owner, repos, term, limit) {
    return (await rpc('code_index_search', {
      p_owner: owner,
      p_repos: repos,
      p_term: term,
      p_limit: limit,
    })) as CodeIndexMatch[];
  },
};
