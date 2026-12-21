import type { DbUserStoryWithRelations } from '@shared/models/database.model';
import type { DetailedTestCase } from '@shared/models/hu-data.model';
import { DataError } from '../data-error';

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
export class UserStoryQueryError extends DataError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'UserStoryQueryError';
  }
}

/** Escenario para el guardado transaccional de escenarios de una HU. */
export interface ScenarioPayload {
  temp_id: string;
  title: string;
  preconditions: string;
  expectedResults: string;
  position: number;
  steps: { step_number: number; action: string }[];
}

/* eslint-disable @typescript-eslint/no-explicit-any -- filas sin tipo, igual que antes del refactor */

/**
 * Contrato de acceso a historias de usuario con sus casos y pasos.
 * Implementación actual: Supabase. En la migración: llamadas al BFF.
 * Todos los métodos lanzan `DataError` si la operación falla.
 */
export abstract class UserStoryPort {
  /** HU con sus casos y pasos, o `null` si no existe. Lanza `UserStoryQueryError` ante otros errores. */
  abstract findWithTestCases(ref: UserStoryRef): Promise<UserStoryRecord | null>;
  /** Crea la HU y devuelve su id. */
  abstract create(payload: Record<string, unknown>): Promise<string | null>;
  abstract updateMetadata(id: string, changes: Record<string, unknown>): Promise<void>;

  /** Guarda escenarios de la HU en una transacción (rpc `save_hu_scenarios_safe`). */
  abstract saveScenariosSafe(userStoryId: string, testCases: ScenarioPayload[]): Promise<any>;
  /** HU sin plan con sus casos y pasos. Devuelve el id de la HU. */
  abstract createIndividual(userStory: DbUserStoryWithRelations): Promise<string>;
  abstract assignToTestPlan(testPlanId: string, userStoryIds: string[]): Promise<void>;
  abstract listOrphans(): Promise<DbUserStoryWithRelations[]>;
  /** `custom_id` de cada HU por su id (o el id si no tiene). */
  abstract customIds(userStoryIds: string[]): Promise<Record<string, string>>;
  /** HU con casos y pasos (sin ordenar). */
  abstract getWithTestCases(userStoryId: string): Promise<any>;
  abstract updateRefinement(userStoryId: string, refinementContext: string, refinementTechnique: string): Promise<void>;

  /** Ajusta las HUs del plan: borra las que no vienen, inserta las nuevas y actualiza las cambiadas. */
  abstract syncPlanUserStories(
    testPlanId: string,
    current: DbUserStoryWithRelations[],
    incoming: DbUserStoryWithRelations[],
  ): Promise<void>;
  /** Reemplaza todas las HUs (con casos y pasos) del plan. */
  abstract replacePlanUserStories(testPlanId: string, userStories: DbUserStoryWithRelations[]): Promise<void>;

  /** Ajusta los casos de la HU a la lista dada (inserta, actualiza y borra). */
  abstract syncTestCases(userStoryId: string, testCases: DetailedTestCase[]): Promise<void>;
  /** Borra casos (y sus pasos) que pertenezcan a la HU. */
  abstract deleteTestCases(userStoryId: string, testCaseIds: string[]): Promise<void>;
  /** Guarda un caso y sus pasos. Devuelve el id del caso. */
  abstract saveTestCase(userStoryId: string, testCase: DetailedTestCase): Promise<string>;
}
