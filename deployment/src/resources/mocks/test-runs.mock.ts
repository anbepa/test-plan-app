import { FAKE_USER } from './session.mock';

const HU_ID = '00000000-0000-4000-a000-000000000001';
const PLAN_ID = '00000000-0000-4000-9000-000000000002';
const STATUSES = ['Pending', 'In Progress', 'Completed', 'Failed', 'Blocked'];
const pad = (n: number) => String(n).padStart(2, '0');

/** HU que la pantalla de corridas lee de `sessionStorage`. */
export const TEST_RUNS_CONTEXT = {
  hu: { id: HU_ID, title: 'Consulta de saldos', sprint: 'Sprint 2', detailedTestCases: [] },
  testPlanId: PLAN_ID,
  testPlanTitle: 'Consulta de saldos',
};

/** `Corrida 01` es la más reciente: la pantalla ordena de la más nueva a la más antigua. */
export const runName = (n: number) => `Corrida ${pad(n)}`;

export const TEST_RUNS_LIST = Array.from({ length: 83 }, (_, i) => {
  const n = i + 1;
  const created = new Date(Date.UTC(2026, 11, 1) - n * 3_600_000).toISOString();
  return {
    id: `00000000-0000-4000-b000-0000000000${pad(n)}`,
    user_id: FAKE_USER.id,
    hu_id: HU_ID,
    hu_title: TEST_RUNS_CONTEXT.hu.title,
    test_plan_id: PLAN_ID,
    test_plan_title: TEST_RUNS_CONTEXT.testPlanTitle,
    name: runName(n),
    status: STATUSES[i % STATUSES.length],
    notes: null,
    tags: [],
    include_all_test_cases: true,
    selected_test_case_ids: [],
    total_test_cases: 4,
    completed_test_cases: i % 5,
    execution_id: null,
    created_at: created,
    updated_at: created,
  };
});
