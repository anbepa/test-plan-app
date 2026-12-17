import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '../supabase-client.service';

export interface RecentTestPlan {
  id: string;
  hu_title: string;
  updated_at: string;
}

/**
 * Consultas livianas de planes de prueba usadas por la interfaz.
 * Igual que `TestRunRepository`: contrato aquí, implementación Supabase abajo.
 */
@Injectable({ providedIn: 'root', useFactory: () => inject(SupabaseTestPlanRepository) })
export abstract class TestPlanRepository {
  /** Últimos planes modificados por el usuario. */
  abstract recentByUser(userId: string, limit: number): Promise<RecentTestPlan[]>;
  /** Nombre de la célula del plan, o `null`. */
  abstract getCellName(testPlanId: string): Promise<string | null>;
  abstract setCellName(testPlanId: string, cellName: string): Promise<void>;
}

@Injectable({ providedIn: 'root' })
export class SupabaseTestPlanRepository extends TestPlanRepository {
  private readonly supabaseClient = inject(SupabaseClientService);

  async recentByUser(userId: string, limit: number): Promise<RecentTestPlan[]> {
    const { data, error } = await this.supabaseClient.supabase
      .from('test_plans')
      .select('id, hu_title, updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return (data ?? []) as RecentTestPlan[];
  }

  async getCellName(testPlanId: string): Promise<string | null> {
    const { data, error } = await this.supabaseClient.supabase
      .from('test_plans')
      .select('cell_name')
      .eq('id', testPlanId)
      .single();
    if (error) throw error;
    return (data as { cell_name?: string | null } | null)?.cell_name ?? null;
  }

  async setCellName(testPlanId: string, cellName: string): Promise<void> {
    const { error } = await this.supabaseClient.supabase
      .from('test_plans')
      .update({ cell_name: cellName })
      .eq('id', testPlanId);
    if (error) throw error;
  }
}
