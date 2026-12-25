import type { DbUserStoryWithRelations } from '@domain/models/database.model';
import {
  AssetEvidence,
  DetailedTestCase,
  ExecutionStep,
  HUData,
  PlanExecution,
  TestCaseExecution,
} from '@domain/models/hu-data.model';

export type CaseStatus = ExecutionStep['status'];

export const STATUS_LABEL: Record<CaseStatus, string> = {
  pending: 'Pendiente',
  'in-progress': 'En Progreso',
  completed: 'Completado',
  failed: 'Falló',
};

/** Estado de un escenario según el de sus pasos. */
export function caseStatus({ steps }: Pick<TestCaseExecution, 'steps'>): CaseStatus {
  if (!steps?.length) return 'pending';
  if (steps.every((step) => step.status === 'completed')) return 'completed';
  if (steps.some((step) => step.status === 'failed')) return 'failed';
  return steps.some((step) => step.status === 'in-progress' || step.status === 'completed') ? 'in-progress' : 'pending';
}

/** Avance por pasos (completados o fallidos) y evidencias de la ejecución. */
export function executionStats(cases: TestCaseExecution[]): { completion: number; evidences: number } {
  const steps = cases.flatMap((tc) => tc.steps);
  const done = steps.filter((step) => step.status === 'completed' || step.status === 'failed').length;
  return {
    completion: steps.length ? (done / steps.length) * 100 : 0,
    evidences: steps.reduce((total, step) => total + (step.evidences || []).length, 0),
  };
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`}`;
}

export function blankStep(numero_paso: number): ExecutionStep {
  return { stepId: newId('step'), numero_paso, accion: 'Nuevo paso', status: 'pending', notes: '', evidences: [] };
}

export function blankCase(): TestCaseExecution {
  return {
    testCaseId: newId('tc'),
    title: 'Nuevo escenario',
    preconditions: '',
    expectedResults: '',
    status: 'pending',
    steps: [blankStep(1)],
  };
}

export function renumber(steps: ExecutionStep[]): ExecutionStep[] {
  return steps.map((step, index) => ({ ...step, numero_paso: index + 1 }));
}

export function moveStep(steps: ExecutionStep[], from: number, to: number): ExecutionStep[] {
  const moved = [...steps];
  moved.splice(to, 0, ...moved.splice(from, 1));
  return renumber(moved);
}

/** Copia con sus propios escenarios y pasos: cambiarla no cambia la original. */
export function cloneExecution(execution: PlanExecution): PlanExecution {
  return {
    ...execution,
    testCases: execution.testCases.map((tc) => ({ ...tc, steps: tc.steps.map((step) => ({ ...step })) })),
  };
}

/** Si la imagen o los datos de la evidencia ya están en memoria (se descargan aparte de la ejecución). */
export function hasContent({ type, tabularData, base64Data }: AssetEvidence): boolean {
  return !!(type === 'csv' ? tabularData : base64Data);
}

/** Cambia las evidencias que tengan esos ids, estén en el paso que estén. */
export function withEvidences(execution: PlanExecution, changed: AssetEvidence[]): PlanExecution {
  const byId = new Map(changed.map((evidence) => [evidence.id, evidence]));
  const stepOf = (step: ExecutionStep): ExecutionStep =>
    step.evidences?.some((evidence) => byId.has(evidence.id))
      ? { ...step, evidences: step.evidences.map((evidence) => byId.get(evidence.id) ?? evidence) }
      : step;
  return { ...execution, testCases: execution.testCases.map((tc) => ({ ...tc, steps: tc.steps.map(stepOf) })) };
}

/** Escenarios iniciales de una ejecución vacía: los de la HU, menos los que se eliminaron de la ejecución. */
export function casesFromHu(cases: DetailedTestCase[], execution: PlanExecution): TestCaseExecution[] {
  const normalize = (title: string) => title.trim().toLowerCase();
  const deletedIds = new Set(execution.deletedTestCaseDbIds);
  const deletedTitles = new Set(execution.deletedTestCaseTitles?.map(normalize));
  return cases
    .map((tc, index): TestCaseExecution => ({
      testCaseId: `tc_${index}`,
      dbId: tc.dbId,
      title: tc.title,
      preconditions: tc.preconditions,
      expectedResults: tc.expectedResults,
      status: 'pending',
      steps: (tc.steps || []).map((step, i) => ({
        stepId: `${tc.title.replace(/\s+/g, '_')}_step_${i}`,
        dbId: step.dbId,
        numero_paso: step.numero_paso,
        accion: step.accion,
        status: 'pending',
        notes: '',
        evidences: [],
      })),
    }))
    .filter((tc) => !(tc.dbId && deletedIds.has(tc.dbId)) && !deletedTitles.has(normalize(tc.title)));
}

/** La HU de una ejecución que se abrió sin ella. */
export function huFromExecution(execution: PlanExecution): HUData {
  return {
    id: execution.huId,
    dbUuid: execution.huDbUuid,
    title: execution.huTitle,
    sprint: '',
    originalInput: { generationMode: 'text', description: '', acceptanceCriteria: '' },
    detailedTestCases: (execution.testCases || []).map((tc) => ({
      dbId: tc.dbId,
      title: tc.title,
      preconditions: tc.preconditions,
      steps: (tc.steps || []).map(({ dbId, numero_paso, accion }) => ({ dbId, numero_paso, accion })),
      expectedResults: tc.expectedResults,
    })),
  };
}

/** UUID de la HU. En las corridas, el propio id de la HU es el UUID. */
export function uuidOf(hu: HUData | null): string | undefined {
  return hu?.dbUuid || ((hu?.id ?? '').length > 30 ? hu!.id : undefined);
}

/** La HU tal como está en la base de datos. */
export function huFromRecord(record: DbUserStoryWithRelations): HUData {
  return {
    id: record.custom_id || record.id!,
    dbUuid: record.id,
    title: record.title,
    sprint: record.sprint || '',
    originalInput: {
      generationMode: (record.generation_mode || 'text') as 'text',
      description: record.description || '',
      acceptanceCriteria: record.acceptance_criteria || '',
    },
    detailedTestCases: (record.test_cases || []).map((tc) => ({
      dbId: tc.id,
      title: tc.title,
      preconditions: tc.preconditions!,
      steps: (tc.test_case_steps || []).map((step) => ({
        dbId: step.id,
        numero_paso: step.step_number,
        accion: step.action,
      })),
      expectedResults: tc.expected_results!,
    })),
  };
}
