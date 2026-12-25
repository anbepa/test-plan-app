import { DbTestPlanWithRelations, TestPlanSummary } from '@domain/models/database.model';

/** Plan de la lista: cabecera con totales (vista resumen) o plan completo con sus HU. */
export type PlanListItem = Partial<DbTestPlanWithRelations & TestPlanSummary> & {
  /** Solo lo traen algunas vistas; si falta se cuenta desde los casos. */
  test_case_steps_count?: number;
};

export interface PlanFilters {
  query: string;
  /** `'all'` = sin filtro. */
  sprint: string;
  cell: string;
}

export const ALL = 'all';
const NO_SPRINT = 'Sin Sprint';

export function normalize(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim();
}

/** Sprint del plan: el de la vista resumen o el más repetido en sus HU (en empate, el último). */
export function mainSprint(plan: PlanListItem): string {
  if (plan.main_sprint) return plan.main_sprint;
  const counts: Record<string, number> = {};
  for (const { sprint } of plan.user_stories ?? []) {
    if (sprint) counts[sprint] = (counts[sprint] ?? 0) + 1;
  }
  const sprints = Object.keys(counts);
  return sprints.length ? sprints.reduce((a, b) => (counts[a] > counts[b] ? a : b)) : NO_SPRINT;
}

export function availableSprints(plans: PlanListItem[]): string[] {
  return sortedUnique(plans.map(mainSprint).map(normalize)).filter((sprint) => sprint !== NO_SPRINT);
}

export function availableCells(plans: PlanListItem[]): string[] {
  return sortedUnique(plans.map((plan) => normalize(plan.cell_name)));
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
}

/** Aplica la búsqueda (nombre del plan, HU o sprint de la HU) y los filtros de sprint y célula. */
export function filterPlans(plans: PlanListItem[], { query, sprint, cell }: PlanFilters): PlanListItem[] {
  const text = query.trim() ? query.toLowerCase() : '';
  return plans.filter(
    (plan) =>
      (!text || matchesText(plan, text)) &&
      (!sprint || sprint === ALL || normalize(mainSprint(plan)) === normalize(sprint)) &&
      (!cell || cell === ALL || normalize(plan.cell_name) === normalize(cell)),
  );
}

function matchesText(plan: PlanListItem, text: string): boolean {
  return (
    !!plan.title?.toLowerCase().includes(text) ||
    !!plan.user_stories?.some(
      (story) => story.title?.toLowerCase().includes(text) || normalize(story.sprint).toLowerCase().includes(text),
    )
  );
}

export function userStoriesCount(plan: PlanListItem): number {
  return plan.user_stories_count ?? plan.user_stories?.length ?? 0;
}

export function testCaseCount(plan: PlanListItem): number {
  return plan.test_cases_count ?? sum(plan.user_stories, (story) => story.test_cases?.length);
}

export function stepsCount(plan: PlanListItem): number {
  return (
    plan.test_case_steps_count ??
    sum(plan.user_stories, (story) => sum(story.test_cases, (testCase) => testCase.test_case_steps?.length))
  );
}

function sum<T>(items: T[] | undefined, count: (item: T) => number | undefined): number {
  return (items ?? []).reduce((total, item) => total + (count(item) || 0), 0);
}

/** Números que muestra el paginador; `-1` es un "...". */
export function pageNumbers(totalPages: number, currentPage: number): number[] {
  if (totalPages <= 5) return Array.from({ length: totalPages }, (_, i) => i + 1);
  if (currentPage <= 3) return [1, 2, 3, 4, -1, totalPages];
  if (currentPage >= totalPages - 2) {
    return [1, -1, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, -1, currentPage - 1, currentPage, currentPage + 1, -1, totalPages];
}

export function formatDate(date: string | undefined): string {
  return date
    ? new Date(date).toLocaleDateString('es-ES', { year: 'numeric', month: '2-digit', day: '2-digit' })
    : 'N/A';
}

export function formatDateTime(date: string | undefined): string {
  return date
    ? new Date(date).toLocaleDateString('es-ES', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'N/A';
}

/** Cada palabra con la primera letra en mayúscula. */
export function capitalizeWords(text: string | undefined): string {
  return (text ?? '')
    .toLowerCase()
    .split(/(\s+|-)/)
    .map((word) => (word.trim() ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join('');
}
