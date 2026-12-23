import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { throwIfDataError } from '@domain/models/common/data-error';
import type { TestRunGateway, TestRunProgress, TestRunRecord } from '@domain/models/test-run/gateway/test-run.gateway';

/** Test Runs en Supabase (`test_runs`). Consultas movidas tal cual desde `TestRunRepository`. */
@Injectable({ providedIn: 'root' })
export class SupabaseTestRunAdapter implements TestRunGateway {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get table() {
    return this.supabaseClient.supabase.from('test_runs');
  }

  async listByUser(userId: string, huId?: string): Promise<TestRunRecord[]> {
    let query = this.table.select('*').eq('user_id', userId);
    if (huId) query = query.eq('hu_id', huId);
    const { data, error } = await query.order('created_at', { ascending: false });
    throwIfDataError(error);
    return (data ?? []) as TestRunRecord[];
  }

  async create(record: TestRunRecord): Promise<void> {
    const { error } = await this.table.insert(record);
    throwIfDataError(error);
  }

  async delete(id: string, userId: string): Promise<void> {
    const { error } = await this.table.delete().eq('id', id).eq('user_id', userId);
    throwIfDataError(error);
  }

  async findExecutionId(id: string): Promise<string | null> {
    const { data, error } = await this.table.select('execution_id').eq('id', id).single();
    throwIfDataError(error);
    return (data as { execution_id?: string | null } | null)?.execution_id ?? null;
  }

  async linkExecution(id: string, userId: string, executionId: string): Promise<void> {
    const { error } = await this.table
      .update({ execution_id: executionId, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId);
    throwIfDataError(error);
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
    throwIfDataError(error);
  }
}
