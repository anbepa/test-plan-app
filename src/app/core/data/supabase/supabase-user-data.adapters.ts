import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '@core/database/supabase-client.service';
import { throwIfDataError } from '../data-error';
import type { HuAgentMemoryPort, HuAgentMemoryRow, HuAgentMemoryUpsert } from '../ports/hu-agent-memory.port';
import type { HuAgentPromptsPort } from '../ports/hu-agent-prompts.port';
import type { GeneralSectionsRow, UserSettingsPort } from '../ports/user-settings.port';

/** Memoria del agente de la HU (`hu_agent_memory`). Consultas movidas tal cual desde `HuAgentService`. */
@Injectable({ providedIn: 'root' })
export class SupabaseHuAgentMemoryAdapter implements HuAgentMemoryPort {
  private readonly supabaseClient = inject(SupabaseClientService);

  async findByKeys(huKeys: string[]): Promise<HuAgentMemoryRow[]> {
    const { data, error } = await this.supabaseClient.supabase
      .from('hu_agent_memory')
      .select('hu_key, technical_context, code_source, files_reviewed, notes, messages, context_updated_at')
      .in('hu_key', huKeys);
    throwIfDataError(error);
    return (data || []) as HuAgentMemoryRow[];
  }

  async upsert(row: HuAgentMemoryUpsert): Promise<void> {
    const { error } = await this.supabaseClient.supabase
      .from('hu_agent_memory')
      .upsert(row, { onConflict: 'user_id,hu_key' });
    throwIfDataError(error);
  }
}

/** Prompts del agente de la HU (`hu_agent_prompts`). Consultas movidas tal cual desde `HuAgentPromptsService`. */
@Injectable({ providedIn: 'root' })
export class SupabaseHuAgentPromptsAdapter implements HuAgentPromptsPort {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get table() {
    return this.supabaseClient.supabase.from('hu_agent_prompts');
  }

  async get(userId: string): Promise<{ prompts: unknown } | null> {
    const { data, error } = await this.table.select('prompts').eq('user_id', userId).maybeSingle();
    throwIfDataError(error);
    return data as { prompts: unknown } | null;
  }

  async save(userId: string, prompts: unknown[]): Promise<void> {
    const { error } = await this.table.upsert({ user_id: userId, prompts }, { onConflict: 'user_id' });
    throwIfDataError(error);
  }

  async remove(userId: string): Promise<void> {
    const { error } = await this.table.delete().eq('user_id', userId);
    throwIfDataError(error);
  }
}

/**
 * Configuración por usuario (`user_general_sections`, `user_cell_lists`). Consultas movidas tal cual desde
 * `PlanSettingsService`, `GeneralSectionsConfigService` y `CellsConfigService`.
 */
@Injectable({ providedIn: 'root' })
export class SupabaseUserSettingsAdapter implements UserSettingsPort {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get db() {
    return this.supabaseClient.supabase;
  }

  async getRiskMatrix(): Promise<unknown> {
    const { data, error } = await this.db.from('user_general_sections').select('risk_matrix').maybeSingle();
    throwIfDataError(error);
    return (data as { risk_matrix?: unknown } | null)?.risk_matrix;
  }

  async saveRiskMatrix(userId: string, config: unknown): Promise<void> {
    const { error } = await this.db
      .from('user_general_sections')
      .upsert({ user_id: userId, risk_matrix: config }, { onConflict: 'user_id' });
    throwIfDataError(error);
  }

  async getGeneralSections(userId: string): Promise<GeneralSectionsRow | null> {
    const { data, error } = await this.db
      .from('user_general_sections')
      .select('repository_link, team_content, plan_title_template, updated_at')
      .eq('user_id', userId)
      .limit(1)
      .maybeSingle();
    throwIfDataError(error);
    return data as GeneralSectionsRow | null;
  }

  async saveGeneralSections(
    userId: string,
    row: Required<Omit<GeneralSectionsRow, 'updated_at'>>,
  ): Promise<string | null> {
    const { data, error } = await this.db
      .from('user_general_sections')
      .upsert({ user_id: userId, ...row }, { onConflict: 'user_id' })
      .select('updated_at')
      .maybeSingle();
    throwIfDataError(error);
    return (data as { updated_at?: string } | null)?.updated_at ?? null;
  }

  async getCells(userId: string): Promise<string[] | null> {
    const { data, error } = await this.db
      .from('user_cell_lists')
      .select('cells')
      .eq('user_id', userId)
      .limit(1)
      .maybeSingle();
    throwIfDataError(error);
    return ((data as { cells?: string[] } | null)?.cells as string[] | undefined) ?? null;
  }

  async saveCells(userId: string, cells: string[]): Promise<void> {
    const { error } = await this.db
      .from('user_cell_lists')
      .upsert({ user_id: userId, cells }, { onConflict: 'user_id' });
    throwIfDataError(error);
  }

  async removeCells(userId: string): Promise<void> {
    const { error } = await this.db.from('user_cell_lists').delete().eq('user_id', userId);
    throwIfDataError(error);
  }
}
