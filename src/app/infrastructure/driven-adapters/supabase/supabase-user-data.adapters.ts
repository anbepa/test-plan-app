import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { throwIfDataError } from '@domain/models/common/data-error';
import type {
  HuAgentMemoryGateway,
  HuAgentMemoryRow,
  HuAgentMemoryUpsert,
} from '@domain/models/hu-agent-memory/gateway/hu-agent-memory.gateway';
import type { PromptAgent } from '@domain/models/agent-prompts/agent-prompt.model';
import type { AgentPromptsGateway } from '@domain/models/agent-prompts/gateway/agent-prompts.gateway';
import type {
  GeneralSectionsRow,
  UserSettingsGateway,
} from '@domain/models/user-settings/gateway/user-settings.gateway';

/** Memoria del agente de la HU (`hu_agent_memory`). Consultas movidas tal cual desde `HuAgentService`. */
@Injectable({ providedIn: 'root' })
export class SupabaseHuAgentMemoryAdapter implements HuAgentMemoryGateway {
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

/** Lista de un agente dentro de la fila del usuario. */
interface AgentPromptList {
  agent: PromptAgent;
  prompts: unknown[];
}

/**
 * Prompts de los agentes (`hu_agent_prompts`): una fila por usuario y, dentro, una lista por agente.
 * Una fila con la lista plana es de antes de que el Agente de QA tuviera prompts: es la del agente de la HU.
 */
@Injectable({ providedIn: 'root' })
export class SupabaseAgentPromptsAdapter implements AgentPromptsGateway {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get table() {
    return this.supabaseClient.supabase.from('hu_agent_prompts');
  }

  async get(userId: string, agent: PromptAgent): Promise<{ prompts: unknown } | null> {
    const list = (await this.lists(userId)).find((item) => item.agent === agent);
    return list ? { prompts: list.prompts } : null;
  }

  async save(userId: string, agent: PromptAgent, prompts: unknown[]): Promise<void> {
    await this.write(userId, [...(await this.othersThan(userId, agent)), { agent, prompts }]);
  }

  async remove(userId: string, agent: PromptAgent): Promise<void> {
    const others = await this.othersThan(userId, agent);
    if (others.length) return this.write(userId, others);
    const { error } = await this.table.delete().eq('user_id', userId);
    throwIfDataError(error);
  }

  private async othersThan(userId: string, agent: PromptAgent): Promise<AgentPromptList[]> {
    return (await this.lists(userId)).filter((item) => item.agent !== agent);
  }

  private async lists(userId: string): Promise<AgentPromptList[]> {
    const { data, error } = await this.table.select('prompts').eq('user_id', userId).maybeSingle();
    throwIfDataError(error);
    if (!data) return [];
    const stored = (data as { prompts: Partial<AgentPromptList>[] }).prompts;
    const lists = stored.filter((item): item is AgentPromptList => !!item?.agent && Array.isArray(item.prompts));
    return lists.length ? lists : [{ agent: 'hu', prompts: stored }];
  }

  private async write(userId: string, prompts: AgentPromptList[]): Promise<void> {
    const { error } = await this.table.upsert({ user_id: userId, prompts }, { onConflict: 'user_id' });
    throwIfDataError(error);
  }
}

/**
 * Configuración por usuario (`user_general_sections`, `user_cell_lists`). Consultas movidas tal cual desde
 * `PlanSettingsService`, `GeneralSectionsConfigService` y `CellsConfigService`.
 */
@Injectable({ providedIn: 'root' })
export class SupabaseUserSettingsAdapter implements UserSettingsGateway {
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
