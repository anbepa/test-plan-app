import { inject, Injectable, signal } from '@angular/core';
import { PlanSettingsService } from '@domain/usecases/plan/plan-settings.service';
import { EMPTY_RISK_MATRIX, RiskMatrixConfig } from '@domain/usecases/plan/risk-matrix';
import { describeError } from '@shared/utils/error-message';

/** Matriz de riesgos: datos de la pestaña Riesgos del plan en Azure. */
@Injectable()
export class RiskMatrixStore {
  private readonly planSettings = inject(PlanSettingsService);
  readonly riskMatrix = signal<RiskMatrixConfig>({ ...EMPTY_RISK_MATRIX });
  readonly savingRisk = signal(false);
  readonly riskInfoMessage = signal<string | null>(null);
  readonly riskErrorMessage = signal<string | null>(null);

  async loadRiskMatrix(): Promise<void> {
    try {
      this.riskMatrix.set(await this.planSettings.loadRiskMatrix());
    } catch {
      /* sin parámetros guardados */
    }
  }

  updateRiskMatrix(change: Partial<RiskMatrixConfig>): void {
    this.riskMatrix.set({ ...this.riskMatrix(), ...change });
  }

  async saveRiskMatrix(): Promise<void> {
    this.riskInfoMessage.set(null);
    this.riskErrorMessage.set(null);
    const config: RiskMatrixConfig = {
      appCode: this.riskMatrix().appCode.trim(),
      repositoryName: this.riskMatrix().repositoryName.trim(),
      repositoryTable: this.riskMatrix().repositoryTable.trim(),
      responsible: this.riskMatrix().responsible.trim(),
    };
    if (!config.appCode || !config.responsible) {
      this.riskErrorMessage.set('El código de aplicación y el responsable son obligatorios.');
      return;
    }
    this.savingRisk.set(true);
    try {
      await this.planSettings.saveRiskMatrix(config);
      this.riskMatrix.set(config);
      this.riskInfoMessage.set('Datos de la matriz de riesgos guardados.');
    } catch (error) {
      this.riskErrorMessage.set(describeError(error, 'No se pudieron guardar los datos.'));
    } finally {
      this.savingRisk.set(false);
    }
  }
}
