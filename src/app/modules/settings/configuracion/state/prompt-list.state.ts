import type { AgentPrompt } from '@domain/models/agent-prompts/agent-prompt.model';
import { AGENT_PROMPT_LIMITS, type AgentPromptsService, newPromptId } from '@core/ai/agent-prompts.service';
import { errorMessage } from '@shared/utils/error-message';

/** Lista editable de los prompts de un agente: ordenar, agregar, guardar y restaurar. */
export class PromptListState {
  readonly limits = AGENT_PROMPT_LIMITS;
  rows: AgentPrompt[] = [];
  loading = false;
  saving = false;
  infoMessage: string | null = null;
  errorMessage: string | null = null;
  isResetConfirmOpen = false;

  constructor(
    private readonly service: AgentPromptsService,
    /** Nombre del agente en los mensajes: «agente de la HU», «Agente de QA». */
    readonly agentName: string,
  ) {}

  get defaultsCount(): number {
    return this.service.defaults.length;
  }

  get summary(): string {
    return `${this.rows.length} prompt${this.rows.length === 1 ? '' : 's'}`;
  }

  async load(): Promise<void> {
    this.loading = true;
    try {
      this.setRows(await this.service.load(true));
    } finally {
      this.loading = false;
    }
  }

  add(): void {
    if (this.rows.length >= AGENT_PROMPT_LIMITS.maxPrompts) return;
    this.rows = [...this.rows, { id: newPromptId(), label: '', text: '' }];
    this.infoMessage = null;
  }

  removeAt(index: number): void {
    this.rows = this.rows.filter((_, i) => i !== index);
    this.infoMessage = null;
  }

  move(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= this.rows.length) return;
    const rows = [...this.rows];
    [rows[index], rows[target]] = [rows[target], rows[index]];
    this.rows = rows;
    this.infoMessage = null;
  }

  async save(): Promise<void> {
    this.clearMessages();
    const incomplete = this.rows.findIndex((p) => !p.label.trim() || !p.text.trim());
    if (incomplete >= 0) {
      this.errorMessage = `El prompt ${incomplete + 1} necesita nombre del botón y texto.`;
      return;
    }
    this.saving = true;
    try {
      this.setRows(await this.service.save(this.rows));
      this.infoMessage = `Prompts guardados. Ya aparecen en el chat del ${this.agentName}.`;
    } catch (error) {
      this.errorMessage = `No se pudieron guardar: ${errorMessage(error) || error}`;
    } finally {
      this.saving = false;
    }
  }

  async confirmReset(): Promise<void> {
    this.isResetConfirmOpen = false;
    this.clearMessages();
    this.saving = true;
    try {
      this.setRows(await this.service.reset());
      this.infoMessage = `Se restauraron los ${this.defaultsCount} prompts predeterminados.`;
    } catch (error) {
      this.errorMessage = `No se pudieron restaurar: ${errorMessage(error) || error}`;
    } finally {
      this.saving = false;
    }
  }

  /** Copia: editar el formulario no cambia lo que ve el chat hasta guardar. */
  private setRows(prompts: AgentPrompt[]): void {
    this.rows = prompts.map((p) => ({ ...p }));
  }

  private clearMessages(): void {
    this.infoMessage = null;
    this.errorMessage = null;
  }
}
