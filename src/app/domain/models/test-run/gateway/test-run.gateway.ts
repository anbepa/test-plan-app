import type { TestRun, TestRunStatus } from '@domain/models/hu-data.model';

/** Fila de la tabla `test_runs` tal como la guarda la base de datos. */
export interface TestRunRecord {
  id: string;
  user_id: string;
  hu_id: string;
  hu_title?: string | null;
  test_plan_id?: string | null;
  test_plan_title?: string | null;
  name: string;
  status: string;
  notes?: string | null;
  tags?: string[] | null;
  include_all_test_cases?: boolean;
  selected_test_case_ids?: string[] | null;
  total_test_cases?: number;
  completed_test_cases?: number;
  execution_id?: string | null;
  created_at?: string;
  updated_at?: string;
  [column: string]: unknown;
}

export interface TestRunProgress {
  status: TestRunStatus;
  completed: number;
  total: number;
}

/** Fila de `test_runs` → modelo `TestRun` de la app (lo usan la pantalla de Test Runs y el Agente de QA). */
export function testRunFromRecord(row: TestRunRecord): TestRun {
  return {
    id: row.id,
    name: row.name || '',
    huId: row.hu_id || '',
    huTitle: row.hu_title || '',
    testPlanId: row.test_plan_id || '',
    testPlanTitle: row.test_plan_title || '',
    status: (row.status as TestRun['status']) || 'Pending',
    notes: row.notes || '',
    tags: row.tags || [],
    milestone: (row['milestone'] as string) || '',
    selectedTestCaseIds: row.selected_test_case_ids || [],
    includeAllTestCases: row.include_all_test_cases ?? true,
    totalTestCases: row.total_test_cases || 0,
    completedTestCases: row.completed_test_cases || 0,
    executionId: row.execution_id || undefined,
    createdAt: new Date(row.created_at as string).getTime(),
    updatedAt: new Date(row.updated_at as string).getTime(),
  };
}

/**
 * Estado del Test Run derivado de sus escenarios (mismo criterio que el resumen de la ejecución):
 * con un escenario fallido la corrida queda fallida, aunque falten otros por ejecutar.
 */
export function testRunProgressOf(statuses: readonly string[]): TestRunProgress {
  const total = statuses.length;
  const completed = statuses.filter((s) => s === 'completed').length;
  let status: TestRunStatus = 'Pending';
  if (statuses.includes('failed')) status = 'Failed';
  else if (total > 0 && completed === total) status = 'Completed';
  else if (statuses.includes('in-progress') || completed > 0) status = 'In Progress';
  return { status, completed, total };
}

/**
 * Una corrida vinculada toma el estado y el avance de su ejecución. "Bloqueada" la elige el usuario
 * (ningún escenario la produce), así que se respeta mientras no haya resultados.
 */
export function withExecutionProgress(run: TestRun, statuses: readonly string[] | undefined): TestRun {
  if (!statuses) return run;
  const { status, completed, total } = testRunProgressOf(statuses);
  return {
    ...run,
    status: run.status === 'Blocked' && status === 'Pending' ? run.status : status,
    completedTestCases: completed,
    totalTestCases: total || run.totalTestCases,
  };
}

/**
 * Contrato de acceso a los "Test Runs" (ejecuciones manuales).
 * Hoy lo implementa `SupabaseTestRunAdapter`; en la migración, el BFF.
 * Todos los métodos lanzan `DataError` si la operación falla.
 */
export abstract class TestRunGateway {
  /** Test runs del usuario (más recientes primero); opcionalmente solo de una HU. */
  abstract listByUser(userId: string, huId?: string): Promise<TestRunRecord[]>;
  abstract create(record: TestRunRecord): Promise<void>;
  abstract delete(id: string, userId: string): Promise<void>;
  /** `execution_id` vinculado a un test run, o `null`. */
  abstract findExecutionId(id: string): Promise<string | null>;
  abstract linkExecution(id: string, userId: string, executionId: string): Promise<void>;
  /** Actualiza el avance. `runOrExecutionId` puede ser el id del run o un id `exec_…`. */
  abstract updateProgress(runOrExecutionId: string, userId: string, progress: TestRunProgress): Promise<void>;
}
