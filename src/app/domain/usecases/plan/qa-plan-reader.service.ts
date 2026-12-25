import { Injectable, inject } from '@angular/core';
import { DatabaseService } from '@domain/usecases/data/database.service';
import type { DbTestPlanWithRelations } from '@domain/models/database.model';
import type {
  QaAppPlanDetail,
  QaAppPlanSummary,
  QaAppUserStory,
  QaPlanReader,
  QaScenarioMatch,
  QaScenarioSearch,
} from '@core/ai/qa-agent/qa-agent.models';

const MAX_PLANS = 100;
/** Planes que se leen a la vez al buscar dentro de los escenarios. */
const READ_AT_ONCE = 6;
const MAX_MATCHES = 40;
const MAX_CLOSEST = 12;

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

/** Palabras que se buscan: sin tildes, género ni plural («duplicadas» encuentra «duplicado»). */
function searchWords(text: string): string[] {
  const words = plain(text).match(/[a-z0-9_]{3,}/g) ?? [];
  return [...new Set(words.map((word) => (word.length > 5 ? word.replace(/(as|os|es|a|o|s)$/, '') : word)))];
}

/**
 * Escenarios que tienen todas las palabras. Si ninguno las tiene, los más cercanos: pesa más una
 * palabra poco común («duplicado») que una que está en casi todos («factura»).
 */
export function findScenarios(plans: readonly QaAppPlanDetail[], text: string): QaScenarioSearch {
  const words = searchWords(text);
  const all = plans.flatMap((plan) => plan.userStories.flatMap((hu) => scenariosOf(plan, hu)));
  const found = all
    .map(({ match, content }) => ({ match, hits: words.filter((word) => content.includes(word)) }))
    .filter(({ hits }) => hits.length);
  const complete = found.filter(({ hits }) => hits.length === words.length);
  if (complete.length || !found.length) {
    const matches = complete.slice(0, MAX_MATCHES).map(({ match }) => match);
    return { matches, total: complete.length, searched: all.length, exact: complete.length > 0 };
  }
  const weight = new Map(
    words.map((word) => [word, 1 / (found.filter(({ hits }) => hits.includes(word)).length || 1)]),
  );
  const score = (hits: string[]) => hits.reduce((sum, word) => sum + weight.get(word)!, 0);
  const closest = found.sort((a, b) => score(b.hits) - score(a.hits)).slice(0, MAX_CLOSEST);
  return { matches: closest.map(({ match }) => match), total: found.length, searched: all.length, exact: false };
}

function scenariosOf(plan: QaAppPlanDetail, hu: QaAppUserStory): { match: QaScenarioMatch; content: string }[] {
  const ref = { planId: plan.id, planTitle: plan.title, huId: hu.customId, huTitle: hu.title };
  return hu.testCases.map((c, index) => ({
    match: { ...ref, n: index + 1, title: c.title },
    content: plain([c.title, c.preconditions, ...c.steps, c.expectedResults].join('\n')),
  }));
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
