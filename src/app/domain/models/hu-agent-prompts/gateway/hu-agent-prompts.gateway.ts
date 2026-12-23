/** Prompts frecuentes del agente de la HU por usuario. Hoy Supabase (`hu_agent_prompts`). */
export abstract class HuAgentPromptsGateway {
  /** Lista guardada del usuario (sin normalizar), o `null` si no tiene fila. */
  abstract get(userId: string): Promise<{ prompts: unknown } | null>;
  abstract save(userId: string, prompts: unknown[]): Promise<void>;
  /** Borra la fila del usuario (vuelve a los predeterminados). */
  abstract remove(userId: string): Promise<void>;
}
