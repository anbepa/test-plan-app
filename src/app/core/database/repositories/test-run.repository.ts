import { Injectable, inject } from '@angular/core';
import type { TestRun } from '@shared/models/hu-data.model';
import { SupabaseClientService } from '../supabase-client.service';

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
  status: string;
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

/** Estado del Test Run derivado de los escenarios ejecutados (mismo criterio que la pantalla de ejecución). */
export function testRunProgressOf(statuses: readonly string[]): TestRunProgress {
  const total = statuses.length;
  const completed = statuses.filter((s) => s === 'completed').length;
  const hasFailed = statuses.includes('failed');
  let status = 'Pending';
  if (total > 0 && completed === total) status = hasFailed ? 'Failed' : 'Completed';
  else if (statuses.includes('in-progress') || completed > 0) status = 'In Progress';
  return { status, completed, total };
}

/**
 * Contrato de acceso a los "Test Runs" (ejecuciones manuales).
 *
 * Los componentes dependen de este contrato y no de Supabase. Hoy lo implementa
 * `SupabaseTestRunRepository`; en la migración se cambia por una versión que llame
 * al BFF (HttpClient) sin tocar los componentes.
 * Todos los métodos lanzan un error si la operación falla.
 */
@Injectable({ providedIn: 'root', useFactory: () => inject(SupabaseTestRunRepository) })
export abstract class TestRunRepository {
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

@Injectable({ providedIn: 'root' })
export class SupabaseTestRunRepository extends TestRunRepository {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get table() {
    return this.supabaseClient.supabase.from('test_runs');
  }

  async listByUser(userId: string, huId?: string): Promise<TestRunRecord[]> {
    let query = this.table.select('*').eq('user_id', userId);
    if (huId) query = query.eq('hu_id', huId);
    const { data, error } = await query.order('created_at', { ascending: false });
    if (error) throw error;
    return (data ?? []) as TestRunRecord[];
  }

  async create(record: TestRunRecord): Promise<void> {
    const { error } = await this.table.insert(record);
    if (error) throw error;
  }

  async delete(id: string, userId: string): Promise<void> {
    const { error } = await this.table.delete().eq('id', id).eq('user_id', userId);
    if (error) throw error;
  }

  async findExecutionId(id: string): Promise<string | null> {
    const { data, error } = await this.table.select('execution_id').eq('id', id).single();
    if (error) throw error;
    return (data as { execution_id?: string | null } | null)?.execution_id ?? null;
  }

  async linkExecution(id: string, userId: string, executionId: string): Promise<void> {
    const { error } = await this.table
      .update({ execution_id: executionId, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId);
    if (error) throw error;
  }

  async updateProgress(runOrExecutionId: string, userId: string, progress: TestRunProgress): Promise<void> {
    let query = this.table.update({
      status: progress.status,
      completed_test_cases: progress.completed,
      total_test_cases: progress.total,
      updated_at: new Date().toISOString(),
    });
    query = runOrExecutionId.startsWith('exec_')
      ? query.eq('execution_id', runOrExecutionId)
      : query.eq('id', runOrExecutionId);
    const { error } = await query.eq('user_id', userId);
    if (error) throw error;
  }
}
