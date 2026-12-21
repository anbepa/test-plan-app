import type { StoredFileInfo } from './evidence-storage.port';

/** Fila de `serenity_report_results` (último reporte Serenity por usuario/ejecución). */
export interface SerenityResultRow {
  id: string;
  name?: string | null;
  backend?: string | null;
  status?: string | null;
  progress?: number | null;
  execution_id?: string | null;
  artifact_download_url?: string | null;
  release_url?: string | null;
  created_at?: string;
}

export type SerenityResultUpsert = Omit<SerenityResultRow, 'created_at'> & { user_id: string };

export type { StoredFileInfo };

/**
 * Resultados del reporte Serenity y bundles temporales que lee el pipeline de Azure.
 * Hoy Supabase (`serenity_report_results`, bucket `execution-evidence`); en la migración, el BFF.
 * Todos los métodos lanzan `DataError` si la operación falla.
 */
export abstract class SerenityResultsPort {
  /** Último reporte del usuario (opcionalmente de una ejecución). */
  abstract latest(userId: string, executionId?: string): Promise<SerenityResultRow[]>;
  abstract findById(id: string): Promise<SerenityResultRow | null>;
  abstract upsert(row: SerenityResultUpsert): Promise<void>;
  abstract remove(id: string, userId: string, executionId?: string): Promise<void>;

  /** Sube el bundle JSON (el primer segmento de `path` es el id del usuario). */
  abstract uploadBundle(path: string, blob: Blob): Promise<void>;
  abstract listBundles(folder: string): Promise<StoredFileInfo[]>;
  abstract removeBundles(paths: string[]): Promise<void>;
}
