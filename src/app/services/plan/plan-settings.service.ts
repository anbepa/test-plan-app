import { Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { SupabaseClientService } from '../database/supabase-client.service';
import { GitHubModelsIntegrationService } from '../integrations/github-models-integration.service';
import { AiModelRouter } from '../ai/ai-model-router.service';
import { ModelCatalog, StageModels, sanitizeStageModels } from '../ai/ai-model-router';
import { RiskMatrixConfig, toRiskMatrixConfig } from './risk-matrix';

/** Parámetros de la cuenta (tabla agent_settings): matriz de riesgos, planes protegidos y modelo por etapa. */
export interface PlanSettings {
  protectedPlanIds: string[];
  riskMatrix: RiskMatrixConfig;
  stageModels: StageModels;
}

@Injectable({ providedIn: 'root' })
export class PlanSettingsService {
  constructor(
    private supabaseClient: SupabaseClientService,
    private modelsIntegration: GitHubModelsIntegrationService,
    private modelRouter: AiModelRouter,
  ) {}

  private get db() {
    return this.supabaseClient.supabase;
  }

  async load(): Promise<PlanSettings> {
    let { data, error } = await this.db.from('agent_settings').select('protected_plan_ids, risk_matrix, stage_models').maybeSingle();
    // Sin la columna stage_models (migración pendiente) se usan los modelos de la conexión.
    if (error && /stage_models/i.test(error.message || '')) ({ data, error } = await this.db.from('agent_settings').select('protected_plan_ids, risk_matrix').maybeSingle());
    if (error) throw new Error(error.message);
    return {
      protectedPlanIds: ((data as any)?.protected_plan_ids || []) as string[],
      riskMatrix: toRiskMatrixConfig((data as any)?.risk_matrix),
      stageModels: sanitizeStageModels((data as any)?.stage_models),
    };
  }

  async saveRiskMatrix(config: RiskMatrixConfig): Promise<void> {
    const { data: userData } = await this.db.auth.getUser();
    const userId = userData?.user?.id;
    if (!userId) throw new Error('Sesión inválida. Inicia sesión nuevamente.');
    const { error } = await this.db.from('agent_settings').upsert({ user_id: userId, risk_matrix: config });
    if (error) throw new Error(error.message);
  }

  /** Configura el modelo por etapa del generador (si no hay parámetros, se usa el de la conexión). */
  async prepareStageModels(): Promise<void> {
    try {
      const [settings, catalog] = await Promise.all([this.load(), this.fetchCatalog()]);
      this.modelRouter.configure(settings.stageModels, catalog);
    } catch { /* sin parámetros: se usa el modelo de la conexión */ }
  }

  private async fetchCatalog(): Promise<ModelCatalog> {
    try {
      const response = await firstValueFrom(this.modelsIntegration.listModels());
      return {
        models: (response?.models || []).filter((m: any) => m.id),
        selectedModel: response?.selectedModel ?? null,
        verified: response?.source === 'copilot',
        error: response?.error,
      };
    } catch (error: any) {
      return { models: [], selectedModel: null, verified: false, error: error?.message || 'No se pudo consultar el catálogo.' };
    }
  }
}
