import { inject } from '@angular/core';
import { BehaviorSubject, type Observable } from 'rxjs';
import type { AgentPrompt, PromptAgent } from '@domain/models/agent-prompts/agent-prompt.model';
import { AgentPromptsGateway } from '@domain/models/agent-prompts/gateway/agent-prompts.gateway';
import { errorMessage } from '@shared/utils/error-message';
import { SessionService } from '@core/auth/session.service';
import { logWarning } from '@shared/utils/log-error';

export const AGENT_PROMPT_LIMITS = { maxPrompts: 12, maxLabel: 40, maxText: 4000 };

/** Limpia una lista que viene de la BD o del formulario: recorta, descarta vacíos y repite ids. */
export function normalizeAgentPrompts(value: unknown): AgentPrompt[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: AgentPrompt[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<AgentPrompt>;
    const label = String(item.label ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, AGENT_PROMPT_LIMITS.maxLabel);
    const text = String(item.text ?? '')
      .trim()
      .slice(0, AGENT_PROMPT_LIMITS.maxText);
    if (!label || !text) continue;
    let id = String(item.id ?? '').trim() || newPromptId();
    while (seen.has(id)) id = newPromptId();
    seen.add(id);
    out.push({ id, label, text });
    if (out.length >= AGENT_PROMPT_LIMITS.maxPrompts) break;
  }
  return out;
}

export function newPromptId(): string {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Prompts frecuentes de un agente, por usuario. Sin lista guardada, los predeterminados.
 * El chat se suscribe a prompts$, así que un cambio en Configuración se ve sin recargar.
 */
export abstract class AgentPromptsService {
  private readonly store = inject(AgentPromptsGateway);
  private readonly session = inject(SessionService);

  private readonly subject: BehaviorSubject<AgentPrompt[]>;
  readonly prompts$: Observable<AgentPrompt[]>;
  private inFlight: Promise<AgentPrompt[]> | null = null;
  private loadedFor = '';

  protected constructor(
    private readonly agent: PromptAgent,
    readonly defaults: AgentPrompt[],
  ) {
    this.subject = new BehaviorSubject(defaults);
    this.prompts$ = this.subject.asObservable();
  }

  /** Carga y publica la lista del usuario de la sesión (una vez por usuario). Si falla, quedan los actuales. */
  async load(force = false): Promise<AgentPrompt[]> {
    const userId = await this.sessionUserId();
    if (!userId) return this.publish(this.defaults);
    if (!force && this.loadedFor === userId) return this.subject.value;
    if (!force && this.inFlight) return this.inFlight;
    this.inFlight = (async () => {
      let data: { prompts: unknown } | null;
      try {
        data = await this.store.get(userId, this.agent);
      } catch (error) {
        logWarning('No se pudieron cargar los prompts del agente', errorMessage(error));
        return this.subject.value;
      }
      this.loadedFor = userId;
      return this.publish(data ? normalizeAgentPrompts(data.prompts) : this.defaults);
    })().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async save(prompts: AgentPrompt[]): Promise<AgentPrompt[]> {
    const clean = normalizeAgentPrompts(prompts);
    const userId = await this.userId();
    await this.store.save(userId, this.agent, clean);
    this.loadedFor = userId;
    return this.publish(clean);
  }

  /** Vuelve a los predeterminados (borra la lista del usuario para este agente). */
  async reset(): Promise<AgentPrompt[]> {
    const userId = await this.userId();
    await this.store.remove(userId, this.agent);
    this.loadedFor = userId;
    return this.publish(this.defaults);
  }

  private publish(prompts: AgentPrompt[]): AgentPrompt[] {
    const copy = prompts.map((p) => ({ ...p }));
    this.subject.next(copy);
    return copy;
  }

  /** Usuario de la sesión local (sin ir a la red); '' si no hay sesión. */
  private async sessionUserId(): Promise<string> {
    return this.session.sessionUserId();
  }

  private async userId(): Promise<string> {
    return this.session.requireVerifiedUserId('Sesión inválida. Inicia sesión nuevamente.');
  }
}
