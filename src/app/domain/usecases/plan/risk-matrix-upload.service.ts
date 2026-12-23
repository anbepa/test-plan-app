import { Injectable, inject } from '@angular/core';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { PlanSettingsService } from './plan-settings.service';
import {
  buildRiskMatrixPayloads,
  normalizeRiskStrategy,
  planRiskFromStrategy,
  riskMatrixMissing,
  riskStrategyMissing,
} from './risk-matrix';

/**
 * Sube a la Matriz de Riesgos del plan en Azure el riesgo guardado en la estrategia de riesgos de
 * un plan de la app. Es el mismo flujo de la pantalla "Estrategia de riesgos" → "Enviar a Azure",
 * sin pantalla, para el Agente de QA.
 */
@Injectable({ providedIn: 'root' })
export class RiskMatrixUploadService {
  private readonly database = inject(DatabaseService);
  private readonly settings = inject(PlanSettingsService);
  private readonly azureEvidence = inject(AzureDevOpsEvidenceService);

  async upload(azurePlanId: number, appPlanId: string): Promise<{ created: number; skipped: number }> {
    const saved = await this.database.getRiskStrategyByTestPlanId(appPlanId);
    if (!saved?.risk_data) {
      throw new Error(
        'El plan de la app no tiene estrategia de riesgos guardada. Complétala en "Estrategia de riesgos".',
      );
    }
    const strategy = normalizeRiskStrategy(saved.risk_data);
    const missingRisk = riskStrategyMissing(strategy);
    if (missingRisk.length) throw new Error(`A la estrategia de riesgos le falta: ${missingRisk.join(', ')}.`);

    const config = await this.settings.loadRiskMatrix();
    const missingConfig = riskMatrixMissing(config);
    if (missingConfig.length)
      throw new Error(`Falta configurar la Matriz de Riesgos (${missingConfig.join(', ')}) en Configuración.`);

    const planId = String(azurePlanId);
    await this.azureEvidence.validateTestPlan(planId);
    const payloads = buildRiskMatrixPayloads([planRiskFromStrategy(strategy)], planId, config);
    const result = await this.azureEvidence.createRiskMatrixEntries(planId, payloads);
    return { created: result.created.length, skipped: result.skipped.length };
  }
}
