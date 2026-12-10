import { Injectable } from '@angular/core';
import { AiStage, ModelCatalog, StageChoice, StageModels, chooseStageModel } from './ai-model-router';

/**
 * Elige el modelo de cada llamada a Copilot según la etapa activa y el catálogo real de la
 * cuenta. Solo el Modo agente activa una etapa (`use`); fuera de él `current()` es ''
 * y las llamadas no cambian.
 */
@Injectable({ providedIn: 'root' })
export class AiModelRouter {
  private stage: AiStage | null = null;
  private models: StageModels = {};
  private catalog: ModelCatalog | null = null;

  configure(models: StageModels, catalog: ModelCatalog | null): void {
    this.models = { ...models };
    this.catalog = catalog;
  }

  use(stage: AiStage | null): void {
    this.stage = stage;
  }

  clear(): void {
    this.stage = null;
  }

  /** Modelo para la llamada que se está armando ('' = el de la conexión). */
  current(): string {
    return this.choice(this.stage).model;
  }

  choice(stage: AiStage | null): StageChoice {
    return chooseStageModel(stage, this.models, this.catalog);
  }
}
