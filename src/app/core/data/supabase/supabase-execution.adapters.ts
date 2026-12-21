import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '@core/database/supabase-client.service';
import { toDataResult, type DataResult } from '../data-error';
import type { EvidenceStoragePort, StoredFileInfo, UploadOptions } from '../ports/evidence-storage.port';
import type { ExecutionRecordsPort, ExecutionRow, ExecutionUpsert } from '../ports/execution-records.port';

const BUCKET = 'execution-evidence';
const TABLE = 'plan_executions';
const EXECUTION_COLUMNS = 'id, hu_id, hu_title, execution_data, created_at, updated_at';

/** Evidencias en Supabase Storage. Llamadas movidas tal cual desde `ExecutionStorageService`. */
@Injectable({ providedIn: 'root' })
export class SupabaseEvidenceStorageAdapter implements EvidenceStoragePort {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get bucket() {
    return this.supabaseClient.supabase.storage.from(BUCKET);
  }

  async upload(path: string, blob: Blob, options: UploadOptions): Promise<DataResult<unknown>> {
    return toDataResult(await this.bucket.upload(path, blob, options));
  }

  async remove(paths: string[]): Promise<DataResult<unknown>> {
    return toDataResult(await this.bucket.remove(paths));
  }

  async download(path: string): Promise<DataResult<Blob>> {
    return toDataResult<Blob>(await this.bucket.download(path));
  }

  async list(folder: string, options: { limit: number }): Promise<DataResult<StoredFileInfo[]>> {
    return toDataResult<StoredFileInfo[]>(await this.bucket.list(folder, options));
  }
}

/** Ejecuciones (`plan_executions`) en Supabase. Consultas movidas tal cual desde `ExecutionStorageService`. */
@Injectable({ providedIn: 'root' })
export class SupabaseExecutionRecordsAdapter implements ExecutionRecordsPort {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get table() {
    return this.supabaseClient.supabase.from(TABLE);
  }

  async listByUser(userId: string, huId?: string): Promise<DataResult<ExecutionRow[]>> {
    let query = this.table.select(EXECUTION_COLUMNS).eq('user_id', userId);
    if (huId) query = query.eq('hu_id', huId);
    return toDataResult<ExecutionRow[]>(await query.order('updated_at', { ascending: false }));
  }

  async get(id: string, userId: string): Promise<DataResult<ExecutionRow>> {
    return toDataResult<ExecutionRow>(
      await this.table.select(EXECUTION_COLUMNS).eq('id', id).eq('user_id', userId).maybeSingle(),
    );
  }

  async upsert(row: ExecutionUpsert): Promise<DataResult<unknown>> {
    return toDataResult(await this.table.upsert(row, { onConflict: 'id' }));
  }

  async delete(id: string, userId: string): Promise<DataResult<unknown>> {
    return toDataResult(await this.table.delete().eq('id', id).eq('user_id', userId));
  }

  async deleteAll(userId: string): Promise<DataResult<unknown>> {
    return toDataResult(await this.table.delete().eq('user_id', userId));
  }
}
