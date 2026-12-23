import type {
  DbTestPlanWithRelations,
  DbUserStoryWithRelations,
  TestPlanSummary,
} from '@domain/models/database.model';

/** Cabecera de plan tal como la devuelve `TestPlanGateway.listHeaders` (vista resumen). */
export function buildPlanHeader(overrides: Partial<TestPlanSummary> = {}): TestPlanSummary {
  return {
    id: 'plan-1',
    title: 'Plan de pagos',
    cell_name: 'Célula Pagos',
    main_sprint: 'Sprint 10',
    user_stories_count: 2,
    test_cases_count: 3,
    created_at: '2026-03-15T10:30:00Z',
    ...overrides,
  };
}

/** `count` cabeceras con ids `plan-1..plan-N` y títulos "Plan N". */
export function buildPlanHeaders(count: number): TestPlanSummary[] {
  return Array.from({ length: count }, (_, i) =>
    buildPlanHeader({ id: `plan-${i + 1}`, title: `Plan ${i + 1}` }),
  );
}

/** HU de base de datos con sus casos y pasos (copia nueva en cada llamada). */
export function buildDbUserStory(overrides: Partial<DbUserStoryWithRelations> = {}): DbUserStoryWithRelations {
  return {
    id: 'us-uuid-1',
    test_plan_id: 'plan-1',
    custom_id: 'HU-1',
    title: 'Pagar factura',
    sprint: 'Sprint 10',
    description: 'Como cliente quiero pagar mi factura',
    acceptance_criteria: '1. Se registra el pago',
    generation_mode: 'text',
    refinement_technique: 'Partición de equivalencia',
    position: 0,
    test_cases: [
      {
        id: 'tc-1',
        user_story_id: 'us-uuid-1',
        title: 'Pago exitoso',
        preconditions: 'Cliente con saldo',
        expected_results: 'Pago aplicado',
        position: 1,
        test_case_steps: [
          { id: 'st-2', test_case_id: 'tc-1', step_number: 2, action: 'Confirmar pago' },
          { id: 'st-1', test_case_id: 'tc-1', step_number: 1, action: 'Ingresar al módulo de pagos' },
        ],
      },
    ],
    ...overrides,
  };
}

/** Plan completo como lo devuelve `TestPlanGateway.getById` (copia nueva en cada llamada). */
export function buildFullTestPlan(overrides: Partial<DbTestPlanWithRelations> = {}): DbTestPlanWithRelations {
  return {
    id: 'plan-1',
    title: 'Plan de pagos',
    repository_link: 'https://dev.azure.com/org/proyecto/_testPlans',
    out_of_scope: 'Integraciones externas',
    strategy: 'Pruebas funcionales manuales',
    limitations: 'Ambiente compartido',
    assumptions: 'Datos de prueba disponibles',
    team: 'QA: Ana',
    cell_name: 'Célula Pagos',
    user_stories: [
      buildDbUserStory(),
      buildDbUserStory({ id: 'us-uuid-2', custom_id: 'HU-2', title: 'Consultar pagos', position: 1, test_cases: [] }),
    ],
    ...overrides,
  };
}
