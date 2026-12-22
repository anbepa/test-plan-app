import type { ExecutionSummary } from '@core/data/ports/execution-records.port';
import type { ExecutionStorageService } from '@core/database/execution-storage.service';
import type {
  AssetEvidence,
  DetailedTestCase,
  ExecutionStep,
  HUData,
  PlanExecution,
  TestCaseExecution,
} from '@shared/models/hu-data.model';

type StepStatus = ExecutionStep['status'];

/** Evidencia de imagen ya hidratada (con base64), lista para la galería. */
export function buildEvidence(id: string, overrides: Partial<AssetEvidence> = {}): AssetEvidence {
  return {
    id,
    stepId: 'step-1',
    fileName: `${id}.png`,
    type: 'image',
    base64Data: 'data:image/png;base64,AAAA',
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

export function buildStep(
  index: number,
  status: StepStatus = 'pending',
  overrides: Partial<ExecutionStep> = {},
): ExecutionStep {
  return {
    stepId: `step-${index}`,
    numero_paso: index,
    accion: `Paso ${index}`,
    status,
    notes: '',
    evidences: [],
    ...overrides,
  };
}

/** Caso de ejecución con un paso por cada estado indicado. */
export function buildTestCase(
  id: string,
  title: string,
  stepStatuses: StepStatus[] = ['pending'],
  overrides: Partial<TestCaseExecution> = {},
): TestCaseExecution {
  return {
    testCaseId: id,
    dbId: `db-${id}`,
    title,
    preconditions: `Precondición de ${title}`,
    expectedResults: `Resultado de ${title}`,
    status: 'pending',
    steps: stepStatuses.map((status, i) => buildStep(i + 1, status, { stepId: `${id}-step-${i + 1}` })),
    ...overrides,
  };
}

/**
 * Ejecución con cuatro escenarios, uno por estado derivado:
 * completado, fallido, en progreso y pendiente.
 */
export function buildExecution(overrides: Partial<PlanExecution> = {}): PlanExecution {
  return {
    id: 'exec_1',
    huId: 'HU-100',
    huTitle: 'Consulta de saldo',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    testCases: [
      buildTestCase('tc-1', 'Login exitoso', ['completed', 'completed'], { status: 'completed' }),
      buildTestCase('tc-2', 'Login con clave errada', ['completed', 'failed'], { status: 'failed' }),
      buildTestCase('tc-3', 'Consulta de saldo', ['completed', 'pending'], { status: 'in-progress' }),
      buildTestCase('tc-4', 'Cierre de sesión', ['pending']),
    ],
    ...overrides,
  };
}

/** Ejecución con `count` escenarios pendientes ("Escenario 1", "Escenario 2", ...). */
export function buildLargeExecution(count: number): PlanExecution {
  return buildExecution({
    testCases: Array.from({ length: count }, (_, i) => buildTestCase(`tc-${i + 1}`, `Escenario ${i + 1}`)),
  });
}

export function buildDetailedTestCases(): DetailedTestCase[] {
  return [
    {
      dbId: 'case-1',
      title: 'Login exitoso',
      preconditions: 'Usuario activo',
      expectedResults: 'Ingresa al portal',
      steps: [
        { numero_paso: 1, accion: 'Abrir el portal' },
        { numero_paso: 2, accion: 'Ingresar credenciales' },
      ],
    },
    {
      dbId: 'case-2',
      title: 'Login con clave errada',
      preconditions: 'Usuario activo',
      expectedResults: 'Muestra error',
      steps: [{ numero_paso: 1, accion: 'Ingresar clave errada' }],
    },
  ];
}

export function buildHu(overrides: Partial<HUData> = {}): HUData {
  return {
    id: 'HU-100',
    title: 'Consulta de saldo',
    sprint: 'Sprint 1',
    originalInput: { generationMode: 'text', description: 'Como cliente…', acceptanceCriteria: 'CA-01' },
    detailedTestCases: buildDetailedTestCases(),
    ...overrides,
  };
}

/** Convierte casos de la HU en una ejecución nueva, igual que `createPlanExecution`. */
export function executionFromCases(huId: string, huTitle: string, cases: DetailedTestCase[]): PlanExecution {
  return {
    id: 'exec_nueva',
    huId,
    huTitle,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    testCases: cases.map((tc, i) => ({
      testCaseId: `tc_${i}`,
      dbId: tc.dbId,
      title: tc.title,
      preconditions: tc.preconditions,
      expectedResults: tc.expectedResults,
      status: 'pending',
      steps: tc.steps.map((s, j) => buildStep(j + 1, 'pending', { stepId: `tc_${i}_step_${j}`, accion: s.accion })),
    })),
  };
}

/** Resumen que reciben las listas para esas ejecuciones. */
export function summariesOf(executions: PlanExecution[]): ExecutionSummary[] {
  return executions.map(({ id, huId, huTitle, createdAt, updatedAt, testCases }) => ({
    id,
    huId,
    huTitle,
    createdAt,
    updatedAt,
    statuses: testCases.map((tc) => tc.status),
  }));
}

export type ExecutionStorageSpy = jasmine.SpyObj<ExecutionStorageService>;

/** `ExecutionStorageService` simulado: no toca Supabase ni Storage. */
export function createExecutionStorageSpy(executions: PlanExecution[] = []): ExecutionStorageSpy {
  const storage = jasmine.createSpyObj<ExecutionStorageService>('ExecutionStorageService', [
    'getExecution',
    'getExecutionsByHU',
    'getExecutionSummaries',
    'saveExecution',
    'saveExecutionNow',
    'deleteExecution',
    'saveImage',
    'getCachedImage',
    'buildStorageIndex',
    'hydrateStepEvidence',
    'getImage',
    'deleteImage',
    'cleanupOrphanedImages',
    'createPlanExecution',
    'updateStepStatus',
    'hydrateAllEvidence',
    'setActiveExecutionId',
  ]);
  storage.getExecution.and.callFake(async (id: string) => executions.find((e) => e.id === id) ?? null);
  storage.getExecutionsByHU.and.callFake(async (huId: string) => executions.filter((e) => e.huId === huId));
  storage.getExecutionSummaries.and.callFake(async (huId?: string) =>
    summariesOf(executions.filter((e) => !huId || e.huId === huId)),
  );
  storage.saveExecution.and.resolveTo();
  storage.saveExecutionNow.and.resolveTo();
  storage.deleteExecution.and.resolveTo();
  storage.saveImage.and.resolveTo();
  storage.getCachedImage.and.returnValue(null);
  storage.buildStorageIndex.and.resolveTo();
  storage.hydrateStepEvidence.and.callFake(async (evidences: AssetEvidence[]) => evidences);
  storage.getImage.and.resolveTo(null);
  storage.deleteImage.and.resolveTo();
  storage.cleanupOrphanedImages.and.resolveTo();
  storage.createPlanExecution.and.callFake(executionFromCases);
  storage.updateStepStatus.and.resolveTo();
  storage.hydrateAllEvidence.and.resolveTo();
  return storage;
}
