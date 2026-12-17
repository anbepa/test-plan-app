import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '../database/supabase-client.service';
import { RiskMatrixConfig, toRiskMatrixConfig } from './risk-matrix';
import { SessionService } from '@core/auth/session.service';

/** Datos de la Matriz de riesgos del usuario (columna risk_matrix de user_general_sections). */
@Injectable({ providedIn: 'root' })
export class PlanSettingsService {
  private supabaseClient = inject(SupabaseClientService);
  private readonly session = inject(SessionService);

  private get db() {
    return this.supabaseClient.supabase;
  }

  async loadRiskMatrix(): Promise<RiskMatrixConfig> {
    const { data, error } = await this.db.from('user_general_sections').select('risk_matrix').maybeSingle();
    if (error) throw new Error(this.explain(error.message));
    return toRiskMatrixConfig((data as any)?.risk_matrix);
  }

  async saveRiskMatrix(config: RiskMatrixConfig): Promise<void> {
    const userId = await this.session.requireVerifiedUserId('Sesión inválida. Inicia sesión nuevamente.');
    const { error } = await this.db
      .from('user_general_sections')
      .upsert({ user_id: userId, risk_matrix: config }, { onConflict: 'user_id' });
    if (error) throw new Error(this.explain(error.message));
  }

  private explain(message: string): string {
    return /risk_matrix/i.test(message || '')
      ? 'Falta aplicar la migración remove_agent_mode.sql en la base de datos (columna risk_matrix).'
      : message;
  }
}
