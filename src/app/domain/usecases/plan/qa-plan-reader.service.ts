import { Injectable, inject } from '@angular/core';
import { DatabaseService } from '@domain/usecases/data/database.service';
import type { DbTestPlanWithRelations } from '@domain/models/database.model';
import type { QaAppPlanDetail, QaAppPlanSummary, QaPlanReader } from '@core/ai/qa-agent/qa-agent.models';

interface PickerStory {
  id: string;
  custom_id?: string | null;
  title?: string | null;
  test_cases?: { count?: number }[];
}

interface PickerPlan {
  id: string;
  title?: string | null;
  created_at?: string;
  user_stories?: PickerStory[];
}

/**
 * Lecturas de planes de la app para el Agente de QA. Usa las mismas consultas que las pantallas
 * (selector de "Nueva ejecución" y vista del plan), sin duplicar lógica de base de datos.
 */
@Injectable({ providedIn: 'root' })
export class QaPlanReaderService implements QaPlanReader {
  private readonly db = inject(DatabaseService);

  async searchPlans(term: string): Promise<{ plans: QaAppPlanSummary[]; total: number }> {
    const { data, count } = await this.db.getPlansForPicker(term, 1, 25);
    return { plans: (data as PickerPlan[]).map(toSummary), total: count };
  }

  async getPlan(id: string): Promise<QaAppPlanDetail | null> {
    const plan = await this.db.getTestPlanById(id);
    return plan ? toDetail(plan) : null;
  }
}

export function toSummary(plan: PickerPlan): QaAppPlanSummary {
  return {
    id: plan.id,
    title: plan.title || 'Sin título',
    createdAt: plan.created_at,
    userStories: (plan.user_stories || []).map((s) => ({
      id: s.id,
      customId: s.custom_id || '',
      title: s.title || '',
      testCases: s.test_cases?.[0]?.count ?? 0,
    })),
  };
}

export function toDetail(plan: DbTestPlanWithRelations): QaAppPlanDetail {
  return {
    id: plan.id || '',
    title: plan.title || 'Sin título',
    cellName: plan.cell_name || undefined,
    userStories: (plan.user_stories || []).map((s) => ({
      id: s.id || '',
      customId: s.custom_id || '',
      title: s.title || '',
      sprint: s.sprint || '',
      acceptanceCriteria: s.acceptance_criteria || '',
      testCases: (s.test_cases || []).map((c) => ({
        title: c.title || '',
        preconditions: c.preconditions || '',
        expectedResults: c.expected_results || '',
        steps: [...(c.test_case_steps || [])]
          .sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0))
          .map((step) => step.action),
      })),
    })),
  };
}
