/** Resultados del reporte Serenity (`serenity_report_results`) en Supabase. */
import { getSupabaseClients } from '../../_session';
import type { SerenityReportGateway, SerenityReportRow } from '../../_core/ports';

const TABLE = 'serenity_report_results';

export const serenityReports: SerenityReportGateway = {
  async findForUser(reportId, userId) {
    const { adminClient } = getSupabaseClients();
    const { data, error } = await adminClient
      .from(TABLE)
      .select('id, user_id, artifact_download_url')
      .eq('id', reportId)
      .eq('user_id', userId)
      .maybeSingle();
    return error || !data ? null : (data as SerenityReportRow);
  },

  async listPrevious(userId, executionId) {
    const { adminClient } = getSupabaseClients();
    const query = adminClient.from(TABLE).select('id, artifact_download_url').eq('user_id', userId);
    const { data } = await (executionId ? query.eq('execution_id', executionId) : query.is('execution_id', null));
    return (data || []) as SerenityReportRow[];
  },

  async removePrevious(userId, executionId) {
    const { adminClient } = getSupabaseClients();
    const query = adminClient.from(TABLE).delete().eq('user_id', userId);
    await (executionId ? query.eq('execution_id', executionId) : query.is('execution_id', null));
  },

  async savePending({ id, userId, executionId }) {
    const { adminClient } = getSupabaseClients();
    await adminClient.from(TABLE).upsert(
      {
        id,
        user_id: userId,
        execution_id: executionId,
        backend: 'azure',
        status: 'pending',
        progress: 0,
      },
      { onConflict: 'id' },
    );
  },
};
