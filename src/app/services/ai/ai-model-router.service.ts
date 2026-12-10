import { Injectable } from '@angular/core';
import { AiStage, DEFAULT_STAGE_MODELS, StageModels, resolveStageModel } from './ai-model-router';

/**
 * Elige el modelo de cada llamada a Copilot según la etapa activa. Solo el Modo agente
 * activa una etapa (`use`); fuera de él `current()` es '' y las llamadas no cambian.
 */
@Injectable({ providedIn: 'root' })
export class AiModelRouter {
  private stage: AiStage | null = null;
  private models: StageModels = { ...DEFAULT_STAGE_MODELS };
  private available: string[] | null = null;

  configure(models: StageModels, available: string[] | null = this.available): void {
    this.models = { ...models };
    this.available = available;
  }

  use(stage: AiStage | null): void {
    this.stage = stage;
  }

  clear(): void {
    this.stage = null;
  }

  /** Modelo para la llamada que se está armando ('' = el de la conexión). */
  current(): string {
    return resolveStageModel(this.stage, this.models, this.available);
  }

  activeStage(): AiStage | null {
    return this.stage;
  }
}
