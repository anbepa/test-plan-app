import type { DataResult } from '../data-error';

/** Fila de `plan_executions` (la ejecución completa va en `execution_data`). */
export interface ExecutionRow {
  id: string;
  hu_id?: string | null;
  hu_title?: string | null;
  execution_data?: unknown;
  created_at?: string;
  updated_at?: string;
}

/** Resumen de una ejecución para las listas: sin pasos ni evidencias. */
export interface ExecutionSummary {
  id: string;
  huId: string;
  huTitle: string;
  createdAt: number;
  updatedAt: number;
  /** Estado de cada escenario, en orden. */
  statuses: string[];
}

export interface ExecutionUpsert {
  id: string;
  user_id: string;
  hu_id: string;
  hu_title: string;
  execution_data: unknown;
  updated_at: string;
}

/**
 * Ejecuciones de planes (`plan_executions`). Devuelve `{ data, error }` (sin lanzar) para
 * conservar los reintentos del servicio de ejecuciones. En la migración: el BFF.
 */
export abstract class ExecutionRecordsPort {
  abstract listByUser(userId: string, huId?: string): Promise<DataResult<ExecutionRow[]>>;
  /** Como `listByUser`, pero solo con lo que muestran las listas (mucho más liviano). */
  abstract listSummaries(userId: string, huId?: string): Promise<DataResult<ExecutionSummary[]>>;
  abstract get(id: string, userId: string): Promise<DataResult<ExecutionRow>>;
  abstract upsert(row: ExecutionUpsert): Promise<DataResult<unknown>>;
  abstract delete(id: string, userId: string): Promise<DataResult<unknown>>;
  abstract deleteAll(userId: string): Promise<DataResult<unknown>>;
}
