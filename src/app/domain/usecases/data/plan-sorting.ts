interface PositionedRow {
  position?: number | null;
  created_at?: string | null;
}

interface StepRow {
  step_number?: number | null;
}

interface CaseRow extends PositionedRow {
  test_case_steps?: StepRow[] | null;
}

interface StoryRow extends PositionedRow {
  test_cases?: CaseRow[];
}

/** Ordena casos por posición; los empates conservan el orden de creación. */
export function sortTestCasesByPosition<T extends PositionedRow>(cases: T[]): T[] {
  return cases
    .map((tc, index) => ({ tc, index }))
    .sort(
      (a, b) =>
        (a.tc.position ?? Number.MAX_SAFE_INTEGER) - (b.tc.position ?? Number.MAX_SAFE_INTEGER) ||
        String(a.tc.created_at || '').localeCompare(String(b.tc.created_at || '')) ||
        a.index - b.index,
    )
    .map(({ tc }) => tc);
}

/** Copia del caso con sus pasos ordenados por número (sin pasos queda `[]`). */
export function withSortedSteps<C extends CaseRow>(tc: C): C {
  return {
    ...tc,
    test_case_steps: [...(tc.test_case_steps || [])].sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0)),
  };
}

/** Casos ordenados por posición, cada uno con sus pasos ordenados. */
export function sortCasesAndSteps<C extends CaseRow>(cases: C[]): C[] {
  return sortTestCasesByPosition(cases).map(withSortedSteps);
}

/** HUs, casos y pasos de un plan en orden estable (posición / número de paso). */
export function sortPlanRelations<T extends { user_stories?: StoryRow[] }>(plan: T): T {
  if (!plan?.user_stories) return plan;
  plan.user_stories = sortTestCasesByPosition(plan.user_stories).map((us) => ({
    ...us,
    test_cases: sortCasesAndSteps(us.test_cases || []),
  })) as T['user_stories'];
  return plan;
}
