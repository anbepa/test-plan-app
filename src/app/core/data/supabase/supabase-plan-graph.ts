import type { SupabaseClient } from '@supabase/supabase-js';
import type { DbUserStoryWithRelations } from '@shared/models/database.model';

/* eslint-disable @typescript-eslint/no-explicit-any -- filas sin tipo, igual que antes del refactor */

const INSERT_CHUNK_SIZE = 200;

export type ChunkTable = 'user_stories' | 'test_cases' | 'test_case_steps';

/** Inserta filas en lotes para evitar límites de tamaño de request (antes `DatabaseHelperService.chunkedInsert`). */
export async function chunkedInsert<T extends Record<string, any>>(
  supabase: SupabaseClient,
  table: ChunkTable,
  rows: T[],
  selectColumns?: string,
): Promise<any[]> {
  if (!rows.length) return [];
  const accumulated: unknown[] = [];

  for (let start = 0; start < rows.length; start += INSERT_CHUNK_SIZE) {
    const chunk = rows.slice(start, start + INSERT_CHUNK_SIZE);
    const query = supabase.from(table).insert(chunk);
    const { data, error } = selectColumns ? await query.select(selectColumns) : await query;
    if (error) {
      console.error(`❌ Error al insertar lote en ${table}:`, error);
      throw new Error(`Error en ${table}: ${error.message || error.hint || JSON.stringify(error)}`);
    }
    if (selectColumns) accumulated.push(...((data as unknown[] | null) || []));
  }

  return accumulated;
}

/** Inserta HUs con sus casos y pasos de un plan (antes `DatabaseService.persistUserStoriesGraph`). */
export async function persistUserStoriesGraph(
  supabase: SupabaseClient,
  testPlanId: string,
  userStories: DbUserStoryWithRelations[],
): Promise<void> {
  const husToInsert = userStories.map((us) => ({
    test_plan_id: testPlanId,
    custom_id: us.custom_id,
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
  }));

  const insertedHUs = await chunkedInsert(supabase, 'user_stories', husToInsert, 'id, custom_id, title, position');
  if (insertedHUs.length !== userStories.length) {
    throw new Error('Mismatch in inserted user stories count');
  }

  const testCasesPayload: any[] = [];
  const tcMetadata: { originalUs: DbUserStoryWithRelations; insertedId: string }[] = [];

  insertedHUs.forEach((insertedHu, index) => {
    const originalUs = userStories[index];
    (originalUs.test_cases || []).forEach((tc) => {
      testCasesPayload.push({
        user_story_id: insertedHu.id,
        title: tc.title,
        preconditions: tc.preconditions,
        expected_results: tc.expected_results,
        position: tc.position,
      });
      tcMetadata.push({ originalUs, insertedId: insertedHu.id });
    });
  });

  if (testCasesPayload.length === 0) return;

  const insertedTCs = await chunkedInsert(supabase, 'test_cases', testCasesPayload, 'id, user_story_id, title');

  const stepsPayload: any[] = [];
  insertedTCs.forEach((insertedTc, index) => {
    const originalTc = tcMetadata[index].originalUs.test_cases?.find((tc) => tc.title === insertedTc.title);
    if (!originalTc) return;
    (originalTc.test_case_steps || []).forEach((step, stepIdx) => {
      stepsPayload.push({
        test_case_id: insertedTc.id,
        step_number: step.step_number ?? stepIdx + 1,
        action: step.action,
      });
    });
  });

  if (stepsPayload.length > 0) {
    await chunkedInsert(supabase, 'test_case_steps', stepsPayload);
  }
}
