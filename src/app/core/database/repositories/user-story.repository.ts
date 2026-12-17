import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '../supabase-client.service';

/** Cómo ubicar una HU: por su id en BD o por plan + id visible (custom_id). */
export type UserStoryRef = { id: string } | { testPlanId: string; customId: string };

export interface UserStoryStepRecord {
  id: string;
  test_case_id?: string;
  step_number: number | null;
  action: string;
}

export interface UserStoryTestCaseRecord {
  id: string;
  user_story_id?: string;
  title: string;
  preconditions: string | null;
  expected_results: string | null;
  position: number | null;
  created_at?: string;
  test_case_steps: UserStoryStepRecord[];
}

export interface UserStoryRecord {
  id: string;
  custom_id?: string | null;
  title?: string | null;
  sprint?: string | null;
  description?: string | null;
  acceptance_criteria?: string | null;
  generation_mode?: string | null;
  refinement_technique?: string | null;
  refinement_context?: string | null;
  test_cases: UserStoryTestCaseRecord[];
}

/** Error de consulta con el código del backend (p. ej. `PGRST116`). */
export class UserStoryQueryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Contrato de acceso a historias de usuario con sus casos y pasos.
 * Implementación actual: Supabase. En la migración: llamadas al BFF.
 */
@Injectable({ providedIn: 'root', useFactory: () => inject(SupabaseUserStoryRepository) })
export abstract class UserStoryRepository {
  /** HU con sus casos y pasos, o `null` si no existe. Lanza `UserStoryQueryError` ante otros errores. */
  abstract findWithTestCases(ref: UserStoryRef): Promise<UserStoryRecord | null>;
  /** Crea la HU y devuelve su id. */
  abstract create(payload: Record<string, unknown>): Promise<string | null>;
  abstract updateMetadata(id: string, changes: Record<string, unknown>): Promise<void>;
}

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

@Injectable({ providedIn: 'root' })
export class SupabaseUserStoryRepository extends UserStoryRepository {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get table() {
    return this.supabaseClient.supabase.from('user_stories');
  }

  async findWithTestCases(ref: UserStoryRef): Promise<UserStoryRecord | null> {
    let query = this.table.select(USER_STORY_WITH_CASES);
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
    const { data, error } = await this.table.insert([payload]).select().single();
    if (error) throw error;
    return (data as { id?: string } | null)?.id ?? null;
  }

  async updateMetadata(id: string, changes: Record<string, unknown>): Promise<void> {
    const { error } = await this.table.update(changes).eq('id', id);
    if (error) throw error;
  }
}
