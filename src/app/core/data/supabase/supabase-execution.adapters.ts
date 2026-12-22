import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '@core/database/supabase-client.service';
import { toDataResult, type DataResult } from '../data-error';
import type { EvidenceStoragePort, StoredFileInfo, UploadOptions } from '../ports/evidence-storage.port';
import type {
  ExecutionRecordsPort,
  ExecutionRow,
  ExecutionSummary,
  ExecutionUpsert,
} from '../ports/execution-records.port';

const BUCKET = 'execution-evidence';
const TABLE = 'plan_executions';
const EXECUTION_COLUMNS = 'id, hu_id, hu_title, execution_data, created_at, updated_at';

/** Escenarios cuyo estado se pide en la consulta liviana; las ejecuciones más grandes se leen completas. */
const SUMMARY_CASES = 40;
const SUMMARY_COLUMNS = [
  'id, hu_id, hu_title, created_at, updated_at',
  'created_ms:execution_data->createdAt',
  'updated_ms:execution_data->updatedAt',
  ...Array.from({ length: SUMMARY_CASES + 1 }, (_, i) => `s${i}:execution_data->testCases->${i}->>status`),
].join(', ');

type SummaryRow = Omit<ExecutionRow, 'execution_data'> & {
  created_ms?: number | null;
  updated_ms?: number | null;
} & Record<`s${number}`, string | null | undefined>;

function toSummary(row: SummaryRow, statuses: string[]): ExecutionSummary {
  return {
    id: row.id,
    huId: row.hu_id ?? '',
    huTitle: row.hu_title ?? '',
    createdAt: row.created_ms || Date.parse(row.created_at ?? ''),
    updatedAt: row.updated_ms || Date.parse(row.updated_at ?? ''),
    statuses,
  };
}

const rowStatuses = (row: SummaryRow): string[] =>
  Array.from({ length: SUMMARY_CASES + 1 }, (_, i) => row[`s${i}`]).filter((s): s is string => !!s);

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

  async listSummaries(userId: string, huId?: string): Promise<DataResult<ExecutionSummary[]>> {
    let query = this.table.select(SUMMARY_COLUMNS).eq('user_id', userId);
    if (huId) query = query.eq('hu_id', huId);
    const { data, error } = toDataResult<SummaryRow[]>(await query.order('updated_at', { ascending: false }));
    if (error || !data) return { data: null, error };

    const large = data.filter((row) => row[`s${SUMMARY_CASES}`]).map((row) => row.id);
    const full = large.length ? await this.fullStatuses(large, userId) : { data: new Map<string, string[]>(), error };
    if (full.error) return { data: null, error: full.error };
    return { data: data.map((row) => toSummary(row, full.data?.get(row.id) ?? rowStatuses(row))), error: null };
  }

  /** Estados de las ejecuciones que no caben en la consulta liviana. */
  private async fullStatuses(ids: string[], userId: string): Promise<DataResult<Map<string, string[]>>> {
    const { data, error } = toDataResult<{ id: string; cases: { status: string }[] | null }[]>(
      await this.table.select('id, cases:execution_data->testCases').eq('user_id', userId).in('id', ids),
    );
    return { data: new Map((data ?? []).map((row) => [row.id, (row.cases ?? []).map((c) => c.status)])), error };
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
