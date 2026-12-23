import { Injectable, inject } from '@angular/core';
import { UserSettingsGateway } from '@domain/models/user-settings/gateway/user-settings.gateway';
import { RiskMatrixConfig, toRiskMatrixConfig } from './risk-matrix';
import { SessionService } from '@core/auth/session.service';
import { errorMessage } from '@shared/utils/error-message';

/** Datos de la Matriz de riesgos del usuario (columna risk_matrix de user_general_sections). */
@Injectable({ providedIn: 'root' })
export class PlanSettingsService {
  private readonly settings = inject(UserSettingsGateway);
  private readonly session = inject(SessionService);

  async loadRiskMatrix(): Promise<RiskMatrixConfig> {
    try {
      return toRiskMatrixConfig(await this.settings.getRiskMatrix());
    } catch (error) {
      throw new Error(this.explain(errorMessage(error) ?? ''));
    }
  }

  async saveRiskMatrix(config: RiskMatrixConfig): Promise<void> {
    const userId = await this.session.requireVerifiedUserId('Sesión inválida. Inicia sesión nuevamente.');
    try {
      await this.settings.saveRiskMatrix(userId, config);
    } catch (error) {
      throw new Error(this.explain(errorMessage(error) ?? ''));
    }
  }

  private explain(message: string): string {
    return /risk_matrix/i.test(message || '')
      ? 'Falta aplicar la migración remove_agent_mode.sql en la base de datos (columna risk_matrix).'
      : message;
  }
}
