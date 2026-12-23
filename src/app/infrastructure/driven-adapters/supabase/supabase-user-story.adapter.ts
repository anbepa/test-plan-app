import { Injectable, inject } from '@angular/core';
import type { DbUserStoryWithRelations } from '@domain/models/database.model';
import type { DetailedTestCase } from '@domain/models/hu-data.model';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { DatabaseHelperService } from '@domain/usecases/data/database-helper.service';
import { throwIfDataError } from '@domain/models/common/data-error';
import {
  UserStoryQueryError,
  type ScenarioPayload,
  type UserStoryGateway,
  type UserStoryRecord,
  type UserStoryRef,
} from '@domain/models/user-story/gateway/user-story.gateway';
import { persistUserStoriesGraph } from './supabase-plan-graph';
import { deleteOwnedTestCases, saveSingleTestCase, syncTestCases } from './supabase-test-cases';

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
export class SupabaseUserStoryAdapter implements UserStoryGateway {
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

  async saveScenariosSafe(userStoryId: string, testCases: ScenarioPayload[]): Promise<unknown> {
    const { data, error } = await this.supabase.rpc('save_hu_scenarios_safe', {
      p_user_story_id: userStoryId,
      p_test_cases: testCases,
    });
    throwIfDataError(error);
    return data;
  }

  async customIds(userStoryIds: string[]): Promise<Record<string, string>> {
    const { data, error } = await this.supabase.from('user_stories').select('id, custom_id').in('id', userStoryIds);
    throwIfDataError(error);
    return Object.fromEntries(
      (data ?? []).map((row: { id: string; custom_id: string | null }) => [row.id, row.custom_id || row.id]),
    );
  }

  async getWithTestCases(userStoryId: string): Promise<DbUserStoryWithRelations | null> {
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
