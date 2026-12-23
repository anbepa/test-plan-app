/** Fila de parámetros generales del usuario (`user_general_sections`). */
export interface GeneralSectionsRow {
  repository_link?: string | null;
  team_content?: string | null;
  plan_title_template?: string | null;
  updated_at?: string | null;
}

/**
 * Configuración por usuario: parámetros generales, matriz de riesgos y lista de células.
 * Hoy Supabase (`user_general_sections`, `user_cell_lists`); en la migración, el BFF.
 * Todos los métodos lanzan `DataError` si la operación falla.
 */
export abstract class UserSettingsGateway {
  /** Matriz de riesgos guardada (sin interpretar), o `undefined`. */
  abstract getRiskMatrix(): Promise<unknown>;
  abstract saveRiskMatrix(userId: string, config: unknown): Promise<void>;

  abstract getGeneralSections(userId: string): Promise<GeneralSectionsRow | null>;
  /** Guarda y devuelve la fecha de actualización (o `null`). */
  abstract saveGeneralSections(
    userId: string,
    row: Required<Omit<GeneralSectionsRow, 'updated_at'>>,
  ): Promise<string | null>;

  /** Lista personalizada de células, o `null` si no tiene. */
  abstract getCells(userId: string): Promise<string[] | null>;
  abstract saveCells(userId: string, cells: string[]): Promise<void>;
  abstract removeCells(userId: string): Promise<void>;
}
