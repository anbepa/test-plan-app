import type { DataResult } from '../../common/data-error';

/** Entrada de un listado de Storage. `id === null` indica una carpeta. */
export interface StoredFileInfo {
  name: string;
  id?: string | null;
  created_at?: string | null;
}

export interface UploadOptions {
  contentType: string;
  upsert?: boolean;
  cacheControl?: string;
}

/**
 * Archivos de evidencia de las ejecuciones (bucket `execution-evidence`).
 * Devuelve `{ data, error }` (sin lanzar) para conservar los reintentos y el manejo
 * de errores del servicio de ejecuciones. En la migración: almacenamiento del BFF.
 */
export abstract class EvidenceStorageGateway {
  abstract upload(path: string, blob: Blob, options: UploadOptions): Promise<DataResult<unknown>>;
  abstract remove(paths: string[]): Promise<DataResult<unknown>>;
  abstract download(path: string): Promise<DataResult<Blob>>;
  abstract list(folder: string, options: { limit: number }): Promise<DataResult<StoredFileInfo[]>>;
}
