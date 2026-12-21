import type { ExecutionRow } from '@core/data/ports/execution-records.port';
import type { DetailedTestCase, PlanExecution } from '@shared/models/hu-data.model';

/**
 * Crea una nueva ejecución de plan
 */
export function createPlanExecution(huId: string, huTitle: string, testCases: DetailedTestCase[]): PlanExecution {
  return {
    id: generateId(),
    huId,
    huTitle,
    huFingerprint: (testCases || [])
      .map((tc) => `${tc.title}|${(tc.steps || []).map((s) => s.accion).join(',')}`)
      .join(';;'),
    testCases: (testCases || []).map((tc, index) => ({
      testCaseId: `tc_${index}`,
      dbId: tc.dbId,
      title: tc.title,
      preconditions: tc.preconditions,
      steps: (tc.steps || []).map((step, stepIndex) => ({
        stepId: `${tc.title.replace(/\s+/g, '_')}_step_${stepIndex}`,
        dbId: step.dbId,
        numero_paso: step.numero_paso,
        accion: step.accion,
        status: 'pending' as const,
        notes: '',
        evidences: [],
      })),
      expectedResults: tc.expectedResults,
      status: 'pending' as const,
    })),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

/** Totales de pasos, avance y evidencias de una ejecución. */
export function executionStats(execution: PlanExecution) {
  let totalSteps = 0;
  let executedSteps = 0; // Se cuentan tanto exitosos como fallidos
  let totalImages = 0;

  execution.testCases.forEach((tc) => {
    tc.steps.forEach((step) => {
      totalSteps++;
      if (step.status === 'completed' || step.status === 'failed') executedSteps++;
      totalImages += (step.evidences || []).length;
    });
  });

  return {
    totalTestCases: execution.testCases.length,
    totalSteps,
    completedSteps: executedSteps,
    completionPercentage: totalSteps > 0 ? (executedSteps / totalSteps) * 100 : 0,
    totalImages,
  };
}

/**
 * Compacta la ejecución para almacenar en JSONB (sin base64 en evidencias)
 */
export function compactExecutionForStorage(execution: PlanExecution): PlanExecution {
  return {
    ...execution,
    huFingerprint: execution.huFingerprint,
    testCases: (execution.testCases || []).map((testCase) => ({
      ...testCase,
      steps: (testCase.steps || []).map((step) => ({
        ...step,
        evidences: (step.evidences || []).map((evidence) => ({
          id: evidence.id,
          stepId: evidence.stepId,
          type: evidence.type || 'image',
          fileName: evidence.fileName,
          timestamp: evidence.timestamp,
          naturalWidth: evidence.naturalWidth,
          naturalHeight: evidence.naturalHeight,
          description: evidence.description,
          // NO guardar base64 en la tabla — solo en Storage
          base64Data: '',
          originalBase64: '',
          tabularData: evidence.tabularData,
          rowColors: evidence.rowColors,
          csvConfig: evidence.csvConfig,
        })),
      })),
    })),
  };
}

/**
 * Convierte un row de la tabla a PlanExecution
 */
export function rowToExecution(row: ExecutionRow): PlanExecution {
  const data = (row.execution_data || {}) as Partial<PlanExecution>;
  return {
    id: row.id || data.id!,
    huId: row.hu_id || data.huId!,
    huDbUuid: data.huDbUuid,
    huTitle: row.hu_title || data.huTitle!,
    huFingerprint: data.huFingerprint,
    testCases: data.testCases || [],
    deletedTestCaseDbIds: data.deletedTestCaseDbIds || [],
    deletedTestCaseTitles: data.deletedTestCaseTitles || [],
    createdAt: data.createdAt || new Date(row.created_at!).getTime(),
    updatedAt: data.updatedAt || new Date(row.updated_at!).getTime(),
    completedAt: data.completedAt,
  };
}

function generateId(): string {
  return `exec_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}
