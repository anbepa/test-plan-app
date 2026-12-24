import type { AssetEvidence, PlanExecution } from '@domain/models/hu-data.model';
import type { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { imageForDocument } from './export-image.utils';

type ExecutionCase = PlanExecution['testCases'][number];
export type ExecutionStep = ExecutionCase['steps'][number];
export type ProgressFn = (current: number, total: number) => void;

/** Reglas comunes a las exportaciones de una ejecución (Word, PDF y Excel). */

/** "2. Título del escenario", o "2. Escenario 2" si no tiene título. */
export function scenarioHeading(title: string | undefined, index: number): string {
  const number = index + 1;
  return `${number}. ${title?.trim() || `Escenario ${number}`}`;
}

/** "3. Acción del paso", o "3. Paso 3" si no tiene acción. */
export function stepHeading(step: { numero_paso?: number; accion?: string }, index: number): string {
  const number = step.numero_paso ?? index + 1;
  return `${number}. ${step.accion?.trim() || `Paso ${number}`}`;
}

/** Pasos del escenario; uno vacío si no tiene, para que la tabla nunca quede sin filas. */
export function stepsToRender(testCase: ExecutionCase): ExecutionStep[] {
  if (Array.isArray(testCase.steps) && testCase.steps.length > 0) return testCase.steps;
  return [{ numero_paso: 1, accion: '', status: 'pending', stepId: '', evidences: [], notes: '' }];
}

/** Columnas y filas configuradas en "Ajustes de reporte". */
export function configuredGrid(step: ExecutionStep): { cols: number; rows: number } {
  return {
    cols: Math.max(1, Number(step.evidenceColumns) || 1),
    rows: Math.max(1, Number(step.evidenceRows) || 1),
  };
}

/** Descarga las evidencias del escenario y deja sus imágenes listas para el documento. */
async function withEvidences(storage: ExecutionStorageService, testCase: ExecutionCase): Promise<ExecutionCase> {
  const evidences = testCase.steps.flatMap((step) => step.evidences || []);
  if (!evidences.length) return testCase;
  await storage.hydrateStepEvidence(evidences);
  const ready = (evidence: AssetEvidence) => {
    const cached = storage.getCachedImage(evidence.id);
    return imageForDocument(cached ? { ...evidence, base64Data: cached.base64Data } : evidence);
  };
  const steps = testCase.steps.map(async (step) => ({
    ...step,
    evidences: await Promise.all((step.evidences || []).map(ready)),
  }));
  return { ...testCase, steps: await Promise.all(steps) };
}

/** Recorre los escenarios de a uno, descargando antes solo sus evidencias, e informa el avance. */
export async function forEachScenario(
  storage: ExecutionStorageService,
  execution: PlanExecution,
  onProgress: ProgressFn | undefined,
  render: (testCase: ExecutionCase, index: number) => void,
): Promise<void> {
  await storage.indexExecution(execution.id);
  for (const [index, testCase] of execution.testCases.entries()) {
    const ready = await withEvidences(storage, testCase);
    onProgress?.(index + 1, execution.testCases.length);
    render(ready, index);
  }
}
