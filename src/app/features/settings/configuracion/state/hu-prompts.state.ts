import { inject } from '@angular/core';
import {
  HU_AGENT_PROMPT_LIMITS,
  HuAgentPrompt,
  HuAgentPromptsService,
  newPromptId,
} from '@core/ai/hu-agent-prompts.service';
import { errorMessage } from '@shared/utils/error-message';

import { PlanDataState } from './plan-data.state';

/** Prompts del agente de la HU: editar, ordenar, guardar y restaurar. */
export abstract class HuPromptsState extends PlanDataState {
  private huAgentPrompts = inject(HuAgentPromptsService);

  // ── Prompts del agente de la HU (botones del chat), por usuario en hu_agent_prompts ──
  readonly promptLimits = HU_AGENT_PROMPT_LIMITS;
  promptRows: HuAgentPrompt[] = [];
  loadingPrompts = false;
  savingPrompts = false;
  promptsInfoMessage: string | null = null;
  promptsErrorMessage: string | null = null;
  isResetPromptsConfirmOpen = false;

  async loadHuAgentPrompts(): Promise<void> {
    this.loadingPrompts = true;
    try {
      this.promptRows = (await this.huAgentPrompts.load(true)).map((p) => ({ ...p }));
    } finally {
      this.loadingPrompts = false;
    }
  }

  addPrompt(): void {
    if (this.promptRows.length >= HU_AGENT_PROMPT_LIMITS.maxPrompts) return;
    this.promptRows = [...this.promptRows, { id: newPromptId(), label: '', text: '', deep: true }];
    this.promptsInfoMessage = null;
  }

  removePrompt(index: number): void {
    this.promptRows = this.promptRows.filter((_, i) => i !== index);
    this.promptsInfoMessage = null;
  }

  movePrompt(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= this.promptRows.length) return;
    const rows = [...this.promptRows];
    [rows[index], rows[target]] = [rows[target], rows[index]];
    this.promptRows = rows;
    this.promptsInfoMessage = null;
  }

  async saveHuAgentPrompts(): Promise<void> {
    this.promptsInfoMessage = null;
    this.promptsErrorMessage = null;
    const incomplete = this.promptRows.findIndex((p) => !p.label.trim() || !p.text.trim());
    if (incomplete >= 0) {
      this.promptsErrorMessage = `El prompt ${incomplete + 1} necesita nombre del botón y texto.`;
      return;
    }
    this.savingPrompts = true;
    try {
      this.promptRows = (await this.huAgentPrompts.save(this.promptRows)).map((p) => ({ ...p }));
      this.promptsInfoMessage = 'Prompts guardados. Ya aparecen en el chat del agente de la HU.';
    } catch (error) {
      this.promptsErrorMessage = `No se pudieron guardar: ${errorMessage(error) || error}`;
    } finally {
      this.savingPrompts = false;
    }
  }

  async confirmResetPrompts(): Promise<void> {
    this.isResetPromptsConfirmOpen = false;
    this.promptsInfoMessage = null;
    this.promptsErrorMessage = null;
    this.savingPrompts = true;
    try {
      this.promptRows = (await this.huAgentPrompts.reset()).map((p) => ({ ...p }));
      this.promptsInfoMessage = 'Se restauraron los 4 prompts predeterminados.';
    } catch (error) {
      this.promptsErrorMessage = `No se pudieron restaurar: ${errorMessage(error) || error}`;
    } finally {
      this.savingPrompts = false;
    }
  }
}
