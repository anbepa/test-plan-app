import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { throwIfDataError } from '@domain/models/common/data-error';
import type { SerenityResultRow, SerenityResultsGateway, StoredFileInfo } from '@domain/models/serenity-results/gateway/serenity-results.gateway';

const TABLE = 'serenity_report_results';
const BUCKET = 'execution-evidence';
const COLUMNS = 'id, name, backend, status, progress, execution_id, artifact_download_url, release_url, created_at';

/** Reporte Serenity en Supabase. Consultas movidas tal cual desde `SerenityReportService`. */
@Injectable({ providedIn: 'root' })
export class SupabaseSerenityResultsAdapter implements SerenityResultsGateway {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get db() {
    return this.supabaseClient.supabase;
  }

  async latest(userId: string, executionId?: string): Promise<SerenityResultRow[]> {
    let query = this.db.from(TABLE).select(COLUMNS).eq('user_id', userId).order('created_at', { ascending: false });
    if (executionId) query = query.eq('execution_id', executionId);
    // Solo se conserva/muestra el último reporte generado (no se guarda histórico).
    const { data, error } = await query.limit(1);
    throwIfDataError(error);
    return (data || []) as SerenityResultRow[];
  }

  async findById(id: string): Promise<SerenityResultRow | null> {
    const { data, error } = await this.db.from(TABLE).select(COLUMNS).eq('id', id).limit(1);
    throwIfDataError(error);
    return ((data || [])[0] as SerenityResultRow | undefined) ?? null;
  }

  async remove(id: string, userId: string, executionId?: string): Promise<void> {
    let query = this.db.from(TABLE).delete().eq('id', id).eq('user_id', userId);
    if (executionId) query = query.eq('execution_id', executionId);
    const { error } = await query;
    throwIfDataError(error);
  }

  async uploadBundle(path: string, blob: Blob): Promise<void> {
    const { error } = await this.db.storage
      .from(BUCKET)
      .upload(path, blob, { contentType: 'application/json', upsert: true });
    throwIfDataError(error);
  }

  async listBundles(folder: string): Promise<StoredFileInfo[]> {
    const { data, error } = await this.db.storage.from(BUCKET).list(folder, { limit: 100 });
    throwIfDataError(error);
    return (data || []) as StoredFileInfo[];
  }

  async removeBundles(paths: string[]): Promise<void> {
    const { error } = await this.db.storage.from(BUCKET).remove(paths);
    throwIfDataError(error);
  }
}
