import type {
  DbRiskStrategy,
  DbTestPlan,
  DbTestPlanWithRelations,
  DbUserStoryWithRelations,
  TestPlanSummary,
} from '@domain/models/database.model';

export interface Page<T> {
  data: T[];
  count: number;
}

export interface PickerPage<T> extends Page<T> {
  matchedHuIds: string[];
}

/** Conteo agregado de PostgREST (`test_cases:test_cases(count)`). */
export interface RowCount {
  count: number;
}

/** HU del selector de planes: columnas mínimas y conteo de casos. */
export interface TestPlanPickerUserStory {
  id: string;
  custom_id: string | null;
  title: string;
  sprint: string | null;
  position: number | null;
  test_cases: RowCount[];
}

/** Plan del selector de "Nueva ejecución" (`searchForPicker`). */
export interface TestPlanPickerRow {
  id: string;
  title: string;
  created_at: string;
  user_stories: TestPlanPickerUserStory[];
}

/**
 * Contrato de acceso a planes de prueba. Implementación actual: Supabase
 * (`core/data/supabase`). En la migración: llamadas al BFF.
 * Todos los métodos lanzan `DataError` si la operación falla.
 */
export abstract class TestPlanGateway {
  /** `true` si el almacenamiento está configurado (sin red). */
  abstract isReady(): boolean;
  /** Nombre de la célula del plan, o `null`. */
  abstract getCellName(testPlanId: string): Promise<string | null>;
  abstract setCellName(testPlanId: string, cellName: string): Promise<void>;

  /** Guarda plan + HUs + casos + pasos en una transacción. Devuelve el id del plan. */
  abstract saveComplete(testPlan: DbTestPlan, userStories: DbUserStoryWithRelations[]): Promise<string>;
  /** Selector de planes: busca por título del plan, ID o título de la HU. */
  abstract searchForPicker(
    userId: string,
    search: string,
    page: number,
    pageSize: number,
  ): Promise<PickerPage<TestPlanPickerRow>>;
  abstract listHeaders(userId: string): Promise<TestPlanSummary[]>;
  abstract getHeaderById(id: string, userId: string): Promise<TestPlanSummary>;
  /** Plan con HUs, casos y pasos (sin ordenar). */
  abstract getById(id: string, userId: string): Promise<DbTestPlanWithRelations>;
  /** Actualiza el plan; con `userId` solo si es del usuario. */
  abstract update(id: string, updates: Partial<DbTestPlan>, userId?: string): Promise<void>;
  abstract delete(id: string, userId: string): Promise<void>;
  abstract getRiskStrategy(testPlanId: string): Promise<DbRiskStrategy | null>;
  abstract upsertRiskStrategy(testPlanId: string, riskData: unknown): Promise<void>;
}
