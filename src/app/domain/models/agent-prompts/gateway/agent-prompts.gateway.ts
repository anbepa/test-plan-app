import type { PromptAgent } from '../agent-prompt.model';

/** Prompts frecuentes de cada agente, por usuario. Hoy Supabase (`hu_agent_prompts`). */
export abstract class AgentPromptsGateway {
  /** Lista guardada del usuario para ese agente (sin normalizar), o `null` si no tiene una propia. */
  abstract get(userId: string, agent: PromptAgent): Promise<{ prompts: unknown } | null>;
  abstract save(userId: string, agent: PromptAgent, prompts: unknown[]): Promise<void>;
  /** Borra la lista de ese agente (vuelve a los predeterminados) sin tocar la del otro. */
  abstract remove(userId: string, agent: PromptAgent): Promise<void>;
}
