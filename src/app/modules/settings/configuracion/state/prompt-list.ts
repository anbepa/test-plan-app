import { computed, signal } from '@angular/core';
import type { AgentPrompt } from '@domain/models/agent-prompts/agent-prompt.model';
import { AGENT_PROMPT_LIMITS, type AgentPromptsService, newPromptId } from '@core/ai/agent-prompts.service';
import { errorMessage } from '@shared/utils/error-message';

/** Lista editable de los prompts de un agente: ordenar, agregar, guardar y restaurar. */
export class PromptList {
  readonly limits = AGENT_PROMPT_LIMITS;
  readonly rows = signal<AgentPrompt[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly infoMessage = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);
  readonly isResetConfirmOpen = signal(false);
  readonly summary = computed(() => `${this.rows().length} prompt${this.rows().length === 1 ? '' : 's'}`);

  constructor(
    private readonly service: AgentPromptsService,
    /** Nombre del agente en los mensajes: «agente de la HU», «Agente de QA». */
    readonly agentName: string,
  ) {}

  get defaultsCount(): number {
    return this.service.defaults.length;
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.setRows(await this.service.load(true));
    } finally {
      this.loading.set(false);
    }
  }

  add(): void {
    if (this.rows().length >= AGENT_PROMPT_LIMITS.maxPrompts) return;
    this.rows.set([...this.rows(), { id: newPromptId(), label: '', text: '' }]);
    this.infoMessage.set(null);
  }

  update(index: number, change: Partial<AgentPrompt>): void {
    this.rows.update((rows) => rows.map((prompt, i) => (i === index ? { ...prompt, ...change } : prompt)));
  }

  removeAt(index: number): void {
    this.rows.set(this.rows().filter((_, i) => i !== index));
    this.infoMessage.set(null);
  }

  move(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= this.rows().length) return;
    const rows = [...this.rows()];
    [rows[index], rows[target]] = [rows[target], rows[index]];
    this.rows.set(rows);
    this.infoMessage.set(null);
  }

  async save(): Promise<void> {
    this.clearMessages();
    const incomplete = this.rows().findIndex((p) => !p.label.trim() || !p.text.trim());
    if (incomplete >= 0) {
      this.errorMessage.set(`El prompt ${incomplete + 1} necesita nombre del botón y texto.`);
      return;
    }
    this.saving.set(true);
    try {
      this.setRows(await this.service.save(this.rows()));
      this.infoMessage.set(`Prompts guardados. Ya aparecen en el chat del ${this.agentName}.`);
    } catch (error) {
      this.errorMessage.set(`No se pudieron guardar: ${errorMessage(error) || error}`);
    } finally {
      this.saving.set(false);
    }
  }

  async confirmReset(): Promise<void> {
    this.isResetConfirmOpen.set(false);
    this.clearMessages();
    this.saving.set(true);
    try {
      this.setRows(await this.service.reset());
      this.infoMessage.set(`Se restauraron los ${this.defaultsCount} prompts predeterminados.`);
    } catch (error) {
      this.errorMessage.set(`No se pudieron restaurar: ${errorMessage(error) || error}`);
    } finally {
      this.saving.set(false);
    }
  }

  /** Copia: editar el formulario no cambia lo que ve el chat hasta guardar. */
  private setRows(prompts: AgentPrompt[]): void {
    this.rows.set(prompts.map((p) => ({ ...p })));
  }

  private clearMessages(): void {
    this.infoMessage.set(null);
    this.errorMessage.set(null);
  }
}
