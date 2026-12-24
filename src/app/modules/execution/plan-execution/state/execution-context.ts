import { logWarning } from '@shared/utils/log-error';

const STORAGE_KEY = 'execute_plan_context_v2';

/** Lo necesario para volver a la misma ejecución y al mismo paso al recargar la página. */
export interface ExecutionContext {
  huId: string;
  testPlanId: string;
  testPlanTitle: string;
  executionId: string;
  activeTestCaseIndex: number;
  activeStepIndex: number;
  origin: string;
  testRunId: string;
}

export function saveExecutionContext(context: ExecutionContext): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...context, updatedAt: Date.now() }));
  } catch (error) {
    logWarning('No se pudo recordar la ejecución abierta', error);
  }
}

export function readExecutionContext(): ExecutionContext | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!saved?.huId) return null;
    const index = (value: unknown) => (Number.isFinite(value) ? (value as number) : 0);
    return {
      huId: saved.huId,
      testPlanId: saved.testPlanId || '',
      testPlanTitle: saved.testPlanTitle || '',
      executionId: saved.executionId || '',
      activeTestCaseIndex: index(saved.activeTestCaseIndex),
      activeStepIndex: index(saved.activeStepIndex),
      origin: saved.origin || 'test-runs',
      testRunId: saved.testRunId || '',
    };
  } catch {
    return null;
  }
}
