/* eslint-disable @typescript-eslint/no-explicit-any -- filas sin tipo, igual que antes del refactor */

/** Ordena casos por posición; los empates conservan el orden de creación. */
export function sortTestCasesByPosition<T extends { position?: number | null; created_at?: string | null }>(
  cases: T[],
): T[] {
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

/** HUs, casos y pasos de un plan en orden estable (posición / número de paso). */
export function sortPlanRelations<T extends { user_stories?: any[] }>(plan: T): T {
  if (!plan?.user_stories) return plan;
  plan.user_stories = sortTestCasesByPosition(plan.user_stories).map((us: any) => ({
    ...us,
    test_cases: sortTestCasesByPosition(us.test_cases || []).map((tc: any) => ({
      ...tc,
      test_case_steps: [...(tc.test_case_steps || [])].sort(
        (a: any, b: any) => (a.step_number ?? 0) - (b.step_number ?? 0),
      ),
    })),
  }));
  return plan;
}
