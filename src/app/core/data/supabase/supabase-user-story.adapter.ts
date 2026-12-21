import { Injectable, inject } from '@angular/core';
import type { DbTestCase, DbUserStoryWithRelations } from '@shared/models/database.model';
import type { DetailedTestCase } from '@shared/models/hu-data.model';
import { SupabaseClientService } from '@core/database/supabase-client.service';
import { DatabaseHelperService } from '@core/database/database-helper.service';
import { throwIfDataError } from '../data-error';
import {
  UserStoryQueryError,
  type ScenarioPayload,
  type UserStoryPort,
  type UserStoryRecord,
  type UserStoryRef,
} from '../ports/user-story.port';
import { persistUserStoriesGraph } from './supabase-plan-graph';
import { deleteOwnedTestCases, saveSingleTestCase, syncTestCases } from './supabase-test-cases';

/* eslint-disable @typescript-eslint/no-explicit-any -- filas sin tipo, igual que antes del refactor */

const USER_STORY_WITH_CASES = `
  id,
  custom_id,
  description,
  acceptance_criteria,
  title,
  sprint,
  generation_mode,
  refinement_technique,
  refinement_context,
  test_cases (
    id,
    user_story_id,
    title,
    preconditions,
    expected_results,
    position,
    created_at,
    test_case_steps!test_case_steps_test_case_id_fkey (
      id,
      test_case_id,
      step_number,
      action
    )
  )
`;

const userStoryRow = (us: DbUserStoryWithRelations) => ({
  title: us.title,
  description: us.description,
  acceptance_criteria: us.acceptance_criteria,
  generated_scope: us.generated_scope,
  generated_test_case_titles: us.generated_test_case_titles,
  generation_mode: us.generation_mode,
  sprint: us.sprint,
  refinement_technique: us.refinement_technique,
  refinement_context: us.refinement_context,
  position: us.position,
});

/** HUs, casos y pasos en Supabase. Consultas movidas tal cual desde `DatabaseService`/`UserStoryRepository`. */
@Injectable({ providedIn: 'root' })
export class SupabaseUserStoryAdapter implements UserStoryPort {
  private readonly supabaseClient = inject(SupabaseClientService);
  private readonly dbHelper = inject(DatabaseHelperService);

  private get supabase() {
    return this.supabaseClient.supabase;
  }

  async findWithTestCases(ref: UserStoryRef): Promise<UserStoryRecord | null> {
    let query = this.supabase.from('user_stories').select(USER_STORY_WITH_CASES);
    query =
      'id' in ref ? query.eq('id', ref.id) : query.eq('test_plan_id', ref.testPlanId).eq('custom_id', ref.customId);
    const { data, error } = await query.limit(1).single();
    if (error) {
      if (error.code === 'PGRST116') return null; // no existe
      throw new UserStoryQueryError(error.code, error.message);
    }
    return data as unknown as UserStoryRecord;
  }

  async create(payload: Record<string, unknown>): Promise<string | null> {
    const { data, error } = await this.supabase.from('user_stories').insert([payload]).select().single();
    throwIfDataError(error);
    return (data as { id?: string } | null)?.id ?? null;
  }

  async updateMetadata(id: string, changes: Record<string, unknown>): Promise<void> {
    const { error } = await this.supabase.from('user_stories').update(changes).eq('id', id);
    throwIfDataError(error);
  }

  async saveScenariosSafe(userStoryId: string, testCases: ScenarioPayload[]): Promise<any> {
    const { data, error } = await this.supabase.rpc('save_hu_scenarios_safe', {
      p_user_story_id: userStoryId,
      p_test_cases: testCases,
    });
    throwIfDataError(error);
    return data;
  }

  async createIndividual(userStory: DbUserStoryWithRelations): Promise<string> {
    const { data: usData, error: usError } = await this.supabase
      .from('user_stories')
      .insert([{ test_plan_id: null, ...userStoryRow(userStory) }])
      .select()
      .single();
    if (usError) console.error('❌ Error al guardar user story individual:', usError);
    throwIfDataError(usError);

    const userStoryId = usData.id;
    for (const tc of userStory.test_cases || []) {
      const testCaseData: DbTestCase = {
        user_story_id: userStoryId,
        title: tc.title,
        preconditions: tc.preconditions,
        expected_results: tc.expected_results,
        position: tc.position,
      };
      const { data: tcData, error: tcError } = await this.supabase
        .from('test_cases')
        .insert([testCaseData])
        .select()
        .single();
      if (tcError) console.error('❌ Error al guardar test case:', tcError);
      throwIfDataError(tcError);

      if (tc.test_case_steps && tc.test_case_steps.length > 0) {
        const stepsData = tc.test_case_steps.map((step) => ({
          test_case_id: tcData.id,
          step_number: step.step_number,
          action: step.action,
        }));
        const { error: stepsError } = await this.supabase.from('test_case_steps').insert(stepsData);
        if (stepsError) console.error('❌ Error al guardar steps:', stepsError);
        throwIfDataError(stepsError);
      }
    }
    return userStoryId;
  }

  async assignToTestPlan(testPlanId: string, userStoryIds: string[]): Promise<void> {
    const { error } = await this.supabase
      .from('user_stories')
      .update({ test_plan_id: testPlanId })
      .in('id', userStoryIds);
    throwIfDataError(error);
  }

  async listOrphans(): Promise<DbUserStoryWithRelations[]> {
    const { data, error } = await this.supabase
      .from('user_stories')
      .select(
        `
          *,
          test_cases (
            *,
            test_case_steps!test_case_steps_test_case_id_fkey (*)
          )
        `,
      )
      .is('test_plan_id', null)
      .order('created_at', { ascending: false });
    throwIfDataError(error);
    return data || [];
  }

  async customIds(userStoryIds: string[]): Promise<Record<string, string>> {
    const { data, error } = await this.supabase.from('user_stories').select('id, custom_id').in('id', userStoryIds);
    throwIfDataError(error);
    return Object.fromEntries(
      (data ?? []).map((row: { id: string; custom_id: string | null }) => [row.id, row.custom_id || row.id]),
    );
  }

  async getWithTestCases(userStoryId: string): Promise<any> {
    const { data, error } = await this.supabase
      .from('user_stories')
      .select(
        `
          *,
          test_cases (
            *,
            test_case_steps!test_case_steps_test_case_id_fkey (
              id,
              test_case_id,
              step_number,
              action,
              created_at
            )
          )
        `,
      )
      .eq('id', userStoryId)
      .single();
    throwIfDataError(error);
    return data;
  }

  async updateRefinement(userStoryId: string, refinementContext: string, refinementTechnique: string): Promise<void> {
    const { error } = await this.supabase
      .from('user_stories')
      .update({
        refinement_context: refinementContext,
        refinement_technique: refinementTechnique,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userStoryId);
    throwIfDataError(error);
  }

  async syncPlanUserStories(
    testPlanId: string,
    current: DbUserStoryWithRelations[],
    incoming: DbUserStoryWithRelations[],
  ): Promise<void> {
    const currentHUMap = new Map(current.filter((hu) => !!hu.id).map((hu) => [hu.id!, hu]));
    const toInsert: DbUserStoryWithRelations[] = [];
    const toUpdate: DbUserStoryWithRelations[] = [];

    for (const incomingHU of incoming) {
      if (incomingHU.id && currentHUMap.has(incomingHU.id)) {
        if (this.dbHelper.hasUserStoryChanged(currentHUMap.get(incomingHU.id)!, incomingHU)) toUpdate.push(incomingHU);
        currentHUMap.delete(incomingHU.id);
      } else {
        toInsert.push(incomingHU);
      }
    }

    const toDeleteIds = [...currentHUMap.keys()];
    if (toDeleteIds.length > 0) {
      const { data: deletedHUs, error } = await this.supabase
        .from('user_stories')
        .delete()
        .in('id', toDeleteIds)
        .select('id');
      throwIfDataError(error);
      const deletedCount = deletedHUs?.length ?? 0;
      if (deletedCount !== toDeleteIds.length) {
        throw new Error(
          `No se pudieron eliminar todas las HUs en BD. Esperadas: ${toDeleteIds.length}, eliminadas: ${deletedCount}`,
        );
      }
    }

    if (toInsert.length > 0) {
      toInsert.forEach((hu) => (hu.test_plan_id = testPlanId));
      await persistUserStoriesGraph(this.supabase, testPlanId, toInsert);
    }

    if (toUpdate.length > 0) {
      const updatesPayload = toUpdate.map((hu) => ({
        id: hu.id,
        test_plan_id: testPlanId,
        custom_id: hu.custom_id,
        ...userStoryRow(hu),
        updated_at: new Date().toISOString(),
      }));
      const { error: updateError } = await this.supabase.from('user_stories').upsert(updatesPayload);
      throwIfDataError(updateError);
    }
  }

  async replacePlanUserStories(testPlanId: string, userStories: DbUserStoryWithRelations[]): Promise<void> {
    await this.supabase.from('user_stories').delete().eq('test_plan_id', testPlanId);
    await persistUserStoriesGraph(this.supabase, testPlanId, userStories);
  }

  syncTestCases(userStoryId: string, testCases: DetailedTestCase[]): Promise<void> {
    return syncTestCases(this.supabase, userStoryId, testCases, (existing, tc) =>
      this.dbHelper.hasTestCaseChanged(existing, tc),
    );
  }

  deleteTestCases(userStoryId: string, testCaseIds: string[]): Promise<void> {
    return deleteOwnedTestCases(this.supabase, userStoryId, testCaseIds);
  }

  saveTestCase(userStoryId: string, testCase: DetailedTestCase): Promise<string> {
    return saveSingleTestCase(this.supabase, userStoryId, testCase);
  }
}
