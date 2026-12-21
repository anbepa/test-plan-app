import type { SupabaseClient } from '@supabase/supabase-js';
import type { DbTestCaseStep } from '@shared/models/database.model';
import type { DetailedTestCase } from '@shared/models/hu-data.model';
import { throwIfDataError } from '../data-error';
import { chunkedInsert } from './supabase-plan-graph';

/* eslint-disable @typescript-eslint/no-explicit-any -- filas sin tipo, igual que antes del refactor */

type TestCaseChanged = (existing: any, incoming: DetailedTestCase) => boolean;

const stepsOf = (testCaseId: string, tc: DetailedTestCase): DbTestCaseStep[] =>
  tc.steps
    .map((s, sIdx) => ({ s, sIdx }))
    .filter(({ s }) => s.accion && s.accion.trim())
    .map(({ s, sIdx }) => ({ test_case_id: testCaseId, step_number: sIdx + 1, action: s.accion }));

async function insertTestCases(supabase: SupabaseClient, userStoryId: string, tcs: DetailedTestCase[]): Promise<void> {
  const tcsPayload = tcs.map((tc) => ({
    user_story_id: userStoryId,
    title: tc.title,
    preconditions: tc.preconditions,
    expected_results: tc.expectedResults,
    position: tc.position,
  }));
  const { data: insertedTCs, error } = await supabase.from('test_cases').insert(tcsPayload).select();
  throwIfDataError(error);
  if (!insertedTCs) return;
  const stepsPayload = insertedTCs.flatMap((inserted, idx) => stepsOf(inserted.id, tcs[idx]));
  if (stepsPayload.length > 0) await chunkedInsert(supabase, 'test_case_steps', stepsPayload);
}

async function updateTestCases(supabase: SupabaseClient, userStoryId: string, tcs: DetailedTestCase[]): Promise<void> {
  const updatesPayload = tcs.map((tc) => ({
    id: tc.dbId,
    user_story_id: userStoryId,
    title: tc.title,
    preconditions: tc.preconditions,
    expected_results: tc.expectedResults,
    position: tc.position,
    updated_at: new Date().toISOString(),
  }));
  const { error } = await supabase.from('test_cases').upsert(updatesPayload);
  throwIfDataError(error);

  const updateIds = tcs.map((tc) => tc.dbId!);
  await supabase.from('test_case_steps').delete().in('test_case_id', updateIds);

  const newStepsPayload = tcs.flatMap((tc) => stepsOf(tc.dbId!, tc));
  if (newStepsPayload.length > 0) await chunkedInsert(supabase, 'test_case_steps', newStepsPayload);
}

/** Antes `DatabaseService.smartUpdateUserStoryTestCases` (mismas consultas). */
export async function syncTestCases(
  supabase: SupabaseClient,
  userStoryId: string,
  testCases: DetailedTestCase[],
  hasChanged: TestCaseChanged,
): Promise<void> {
  const { data: existingTCs, error } = await supabase
    .from('test_cases')
    .select('*, test_case_steps!test_case_steps_test_case_id_fkey(*)')
    .eq('user_story_id', userStoryId);
  throwIfDataError(error);

  const existingMap = new Map((existingTCs || []).map((tc) => [tc.id, tc]));
  const tcsToInsert: DetailedTestCase[] = [];
  const tcsToUpdate: DetailedTestCase[] = [];

  for (const tc of testCases) {
    if (tc.dbId && existingMap.has(tc.dbId)) {
      if (hasChanged(existingMap.get(tc.dbId)!, tc)) tcsToUpdate.push(tc);
      existingMap.delete(tc.dbId);
    } else {
      tcsToInsert.push(tc);
    }
  }

  const tcsToDeleteIds = [...existingMap.keys()];
  if (tcsToDeleteIds.length > 0) {
    const { error: deleteStepsError } = await supabase
      .from('test_case_steps')
      .delete()
      .in('test_case_id', tcsToDeleteIds);
    throwIfDataError(deleteStepsError);
    const { error: deleteCasesError } = await supabase.from('test_cases').delete().in('id', tcsToDeleteIds);
    throwIfDataError(deleteCasesError);
  }

  if (tcsToInsert.length > 0) await insertTestCases(supabase, userStoryId, tcsToInsert);
  if (tcsToUpdate.length > 0) await updateTestCases(supabase, userStoryId, tcsToUpdate);
}

/** Antes `DatabaseService.deleteTestCasesFromUserStory`: solo borra casos de la HU indicada. */
export async function deleteOwnedTestCases(
  supabase: SupabaseClient,
  userStoryId: string,
  testCaseIds: string[],
): Promise<void> {
  const { data: owned, error: ownedError } = await supabase
    .from('test_cases')
    .select('id')
    .eq('user_story_id', userStoryId)
    .in('id', testCaseIds);
  throwIfDataError(ownedError);

  const ids = (owned || []).map((row: any) => row.id);
  if (ids.length === 0) return;

  const { error: stepsError } = await supabase.from('test_case_steps').delete().in('test_case_id', ids);
  throwIfDataError(stepsError);
  const { error: casesError } = await supabase.from('test_cases').delete().in('id', ids);
  throwIfDataError(casesError);
}

/**
 * Antes `DatabaseService.saveSingleTestCase`. Un caso existente conserva su posición;
 * uno nuevo va al final. Los pasos nuevos se insertan antes de borrar los anteriores.
 */
export async function saveSingleTestCase(
  supabase: SupabaseClient,
  userStoryId: string,
  testCase: DetailedTestCase,
): Promise<string> {
  let testCaseId = testCase.dbId;
  const fields = {
    title: testCase.title,
    preconditions: testCase.preconditions || '',
    expected_results: testCase.expectedResults || '',
  };

  if (testCaseId) {
    const { error: tcError } = await supabase.from('test_cases').update(fields).eq('id', testCaseId);
    throwIfDataError(tcError);
  } else {
    const { data: last } = await supabase
      .from('test_cases')
      .select('position')
      .eq('user_story_id', userStoryId)
      .order('position', { ascending: false, nullsFirst: false })
      .limit(1);
    const nextPosition = ((last && last[0]?.position) ?? -1) + 1;
    const { data: tcData, error: tcError } = await supabase
      .from('test_cases')
      .insert({ ...fields, user_story_id: userStoryId, position: nextPosition })
      .select('id')
      .single();
    throwIfDataError(tcError);
    testCaseId = tcData!.id as string;
  }

  const { data: oldSteps, error: oldStepsError } = await supabase
    .from('test_case_steps')
    .select('id')
    .eq('test_case_id', testCaseId);
  throwIfDataError(oldStepsError);

  const validSteps = (testCase.steps || []).filter((s) => s.accion?.trim());
  if (validSteps.length > 0) {
    const stepsToInsert = validSteps.map((s, idx) => ({
      test_case_id: testCaseId,
      step_number: idx + 1,
      action: s.accion,
    }));
    const { error: stepError } = await supabase.from('test_case_steps').insert(stepsToInsert);
    throwIfDataError(stepError);
  }

  const oldStepIds = (oldSteps || []).map((row: any) => row.id);
  if (oldStepIds.length > 0) {
    const { error: delError } = await supabase.from('test_case_steps').delete().in('id', oldStepIds);
    throwIfDataError(delError);
  }

  return testCaseId;
}
