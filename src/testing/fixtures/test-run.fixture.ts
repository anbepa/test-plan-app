import type { TestRunRecord } from '@domain/models/test-run/gateway/test-run.gateway';
import { FAKE_USER_ID } from './session.fixture';

/** Fila de `test_runs` tal como la devuelve el puerto. */
export function buildTestRunRecord(overrides: Partial<TestRunRecord> = {}): TestRunRecord {
  return {
    id: 'tr-1',
    user_id: FAKE_USER_ID,
    hu_id: 'HU-100',
    hu_title: 'Consulta de saldo',
    test_plan_id: 'plan-1',
    test_plan_title: 'Plan Sprint 1',
    name: 'Regresión',
    status: 'Pending',
    notes: '',
    tags: [],
    include_all_test_cases: true,
    selected_test_case_ids: [],
    total_test_cases: 2,
    completed_test_cases: 0,
    execution_id: null,
    created_at: '2026-01-10T10:00:00.000Z',
    updated_at: '2026-01-10T10:00:00.000Z',
    ...overrides,
  };
}
