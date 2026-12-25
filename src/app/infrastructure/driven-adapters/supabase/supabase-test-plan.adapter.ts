import { Injectable, inject } from '@angular/core';
import type {
  DbRiskStrategy,
  DbTestPlan,
  DbTestPlanWithRelations,
  DbUserStoryWithRelations,
  TestPlanSummary,
} from '@domain/models/database.model';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { throwIfDataError } from '@domain/models/common/data-error';
import type { PickerPage, TestPlanPickerRow, TestPlanGateway } from '@domain/models/test-plan/gateway/test-plan.gateway';
import { logError } from '@shared/utils/log-error';

const PLAN_WITH_RELATIONS = `
          *,
          user_stories (
            *,
            test_cases (
              *,
              test_case_steps!test_case_steps_test_case_id_fkey (*)
            )
          )
        `;

/** Planes de prueba en Supabase. Consultas movidas tal cual desde `DatabaseService`/`TestPlanRepository`. */
@Injectable({ providedIn: 'root' })
export class SupabaseTestPlanAdapter implements TestPlanGateway {
  private readonly supabaseClient = inject(SupabaseClientService);

  isReady(): boolean {
    return this.supabaseClient.isReady();
  }

  private get supabase() {
    return this.supabaseClient.supabase;
  }

  async getCellName(testPlanId: string): Promise<string | null> {
    const { data, error } = await this.supabase.from('test_plans').select('cell_name').eq('id', testPlanId).single();
    throwIfDataError(error);
    return (data as { cell_name?: string | null } | null)?.cell_name ?? null;
  }

  async setCellName(testPlanId: string, cellName: string): Promise<void> {
    const { error } = await this.supabase.from('test_plans').update({ cell_name: cellName }).eq('id', testPlanId);
    throwIfDataError(error);
  }

  async saveComplete(testPlan: DbTestPlan, userStories: DbUserStoryWithRelations[]): Promise<string> {
    const { data, error } = await this.supabase.rpc('save_complete_test_plan', {
      p_test_plan: testPlan,
      p_user_stories: userStories,
    });
    if (error) logError('Error RPC save_complete_test_plan', error);
    throwIfDataError(error);
    return data.id;
  }

  async searchForPicker(
    userId: string,
    search: string,
    page: number,
    pageSize: number,
  ): Promise<PickerPage<TestPlanPickerRow>> {
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    // Caracteres reservados por los filtros de PostgREST (or/ilike).
    const term = search.replace(/[%,()*\\]/g, ' ').trim();

    let query = this.supabase
      .from('test_plans')
      .select(
        `
        id, title, created_at,
        user_stories ( id, custom_id, title, sprint, position, test_cases:test_cases(count) )
      `,
        { count: 'exact' },
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(from, to);

    let matchedHuIds: string[] = [];
    if (term) {
      // HUs cuyo ID o título coinciden: se incluyen sus planes aunque el título del plan no coincida.
      const { data: hus } = await this.supabase
        .from('user_stories')
        .select('id, test_plan_id')
        .or(`custom_id.ilike.%${term}%,title.ilike.%${term}%`)
        .limit(300);
      matchedHuIds = (hus || []).map((h) => h.id);
      const planIds = Array.from(new Set((hus || []).map((h) => h.test_plan_id).filter(Boolean)));
      query = planIds.length
        ? query.or(`title.ilike.%${term}%,id.in.(${planIds.join(',')})`)
        : query.ilike('title', `%${term}%`);
    }

    const { data, error, count } = await query;
    if (error) logError('Error al buscar planes para el selector', error);
    throwIfDataError(error);
    return { data: data || [], count: count || 0, matchedHuIds };
  }

  async listHeaders(userId: string): Promise<TestPlanSummary[]> {
    const { data, error } = await this.supabase
      .from('v_test_plan_summary')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    throwIfDataError(error);
    return data || [];
  }

  async getHeaderById(id: string, userId: string): Promise<TestPlanSummary> {
    const { data, error } = await this.supabase
      .from('v_test_plan_summary')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .single();
    throwIfDataError(error);
    return data;
  }

  async getById(id: string, userId: string): Promise<DbTestPlanWithRelations> {
    const { data, error } = await this.supabase
      .from('test_plans')
      .select(PLAN_WITH_RELATIONS)
      .eq('id', id)
      .eq('user_id', userId)
      .single();
    if (error) logError('Error al obtener test plan', error);
    throwIfDataError(error);
    return data;
  }

  async update(id: string, updates: Partial<DbTestPlan>, userId?: string): Promise<void> {
    let query = this.supabase.from('test_plans').update(updates).eq('id', id);
    if (userId) query = query.eq('user_id', userId);
    const { error } = await query;
    throwIfDataError(error);
  }

  async delete(id: string, userId: string): Promise<void> {
    const { error } = await this.supabase.from('test_plans').delete().eq('id', id).eq('user_id', userId);
    throwIfDataError(error);
  }

  async getRiskStrategy(testPlanId: string): Promise<DbRiskStrategy | null> {
    const { data, error } = await this.supabase
      .from('test_plan_risk_strategies')
      .select('*')
      .eq('test_plan_id', testPlanId)
      .maybeSingle();
    if (error) logError('Error al obtener riesgo del plan', error);
    throwIfDataError(error);
    return data;
  }

  async upsertRiskStrategy(testPlanId: string, riskData: unknown): Promise<void> {
    const payload = { test_plan_id: testPlanId, risk_data: riskData, updated_at: new Date().toISOString() };
    const { error } = await this.supabase
      .from('test_plan_risk_strategies')
      .upsert(payload, { onConflict: 'test_plan_id' });
    if (error) logError('Error al guardar riesgo del plan', error);
    throwIfDataError(error);
  }
}
