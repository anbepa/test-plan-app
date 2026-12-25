import { Injectable, inject } from '@angular/core';
import { DatabaseService } from '@domain/usecases/data/database.service';
import type { DbTestPlanWithRelations } from '@domain/models/database.model';
import type {
  QaAppPlanDetail,
  QaAppPlanSummary,
  QaPlanReader,
  QaScenarioMatch,
  QaScenarioSearch,
} from '@core/ai/qa-agent/qa-agent.models';

const MAX_PLANS = 100;
/** Planes que se leen a la vez al buscar dentro de los escenarios. */
const READ_AT_ONCE = 6;
const MAX_MATCHES = 40;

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

  async searchScenarios(text: string): Promise<QaScenarioSearch> {
    const { data } = await this.db.getPlansForPicker('', 1, MAX_PLANS);
    const ids = (data as PickerPlan[]).map((plan) => plan.id);
    const plans: QaAppPlanDetail[] = [];
    for (let i = 0; i < ids.length; i += READ_AT_ONCE) {
      const batch = await Promise.all(ids.slice(i, i + READ_AT_ONCE).map((id) => this.getPlan(id)));
      plans.push(...batch.filter((plan) => plan !== null));
    }
    return findScenarios(plans, text);
  }
}

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Palabras que se buscan: sin tildes ni la terminación del plural («facturas» encuentra «factura»). */
function searchWords(text: string): string[] {
  const words = plain(text).match(/[a-z0-9_]{3,}/g) ?? [];
  return [...new Set(words.map((word) => (word.length > 5 ? word.replace(/(es|s)$/, '') : word)))];
}

/** Escenarios que tienen todas las palabras; si ninguno las tiene, los que tienen más. */
export function findScenarios(plans: readonly QaAppPlanDetail[], text: string): QaScenarioSearch {
  const words = searchWords(text);
  const scored: { hits: number; match: QaScenarioMatch }[] = [];
  let searched = 0;
  for (const plan of plans) {
    for (const hu of plan.userStories) {
      hu.testCases.forEach((c, index) => {
        searched++;
        const content = plain([c.title, c.preconditions, ...c.steps, c.expectedResults].join('\n'));
        const hits = words.filter((word) => content.includes(word)).length;
        const ref = { planId: plan.id, planTitle: plan.title, huId: hu.customId, huTitle: hu.title };
        if (hits) scored.push({ hits, match: { ...ref, n: index + 1, title: c.title } });
      });
    }
  }
  const best = Math.max(0, ...scored.map((s) => s.hits));
  const found = scored.filter((s) => s.hits === best).map((s) => s.match);
  return { matches: found.slice(0, MAX_MATCHES), total: found.length, searched, exact: best === words.length };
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
