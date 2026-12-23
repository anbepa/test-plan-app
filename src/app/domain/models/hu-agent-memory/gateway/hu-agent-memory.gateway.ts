/** Fila de `hu_agent_memory` (memoria del agente de la HU por usuario y clave). */
export interface HuAgentMemoryRow {
  hu_key: string;
  technical_context?: string | null;
  code_source?: Record<string, unknown> | null;
  files_reviewed?: string[] | null;
  notes?: string[] | null;
  messages?: unknown[] | null;
  context_updated_at?: string | null;
}

/** Cambios a guardar: se combinan con la fila existente del mismo `user_id` + `hu_key`. */
export type HuAgentMemoryUpsert = { user_id: string; hu_key: string } & Partial<Omit<HuAgentMemoryRow, 'hu_key'>>;

/** Memoria del agente de la HU. Hoy Supabase (`hu_agent_memory`); en la migración, el BFF. */
export abstract class HuAgentMemoryGateway {
  /** Filas de las claves dadas (del usuario de la sesión). */
  abstract findByKeys(huKeys: string[]): Promise<HuAgentMemoryRow[]>;
  abstract upsert(row: HuAgentMemoryUpsert): Promise<void>;
}
