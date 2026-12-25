import { DetailedTestCase, HUData, TestRun, TestRunStatus } from '@domain/models/hu-data.model';
import type { ExecutionSummary } from '@domain/models/execution-records/gateway/execution-records.gateway';
import { testRunProgressOf } from '@domain/models/test-run/gateway/test-run.gateway';

const STATUS: Record<TestRunStatus, { label: string; cssClass: string }> = {
  Pending: { label: 'Pendiente', cssClass: 'status-pending' },
  'In Progress': { label: 'En Progreso', cssClass: 'status-in-progress' },
  Completed: { label: 'Completado', cssClass: 'status-completed' },
  Failed: { label: 'Fallido', cssClass: 'status-failed' },
  Blocked: { label: 'Bloqueado', cssClass: 'status-blocked' },
};

export const STATUS_OPTIONS = Object.keys(STATUS) as TestRunStatus[];

export const statusLabel = (status: TestRunStatus): string => STATUS[status]?.label ?? status;
export const statusClass = (status: TestRunStatus): string => (STATUS[status] ?? STATUS.Pending).cssClass;

export function progressPercent(run: TestRun): number {
  return run.totalTestCases ? Math.round((run.completedTestCases / run.totalTestCases) * 100) : 0;
}

export function runDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('es-CO', { month: 'numeric', day: 'numeric', year: 'numeric' });
}

/** Tiempo transcurrido en corto: "hace 5 min". */
export function shortTimeAgo(timestamp: number): string {
  const { minutes, hours, days } = elapsedSince(timestamp);
  if (minutes < 1) return 'justo ahora';
  if (minutes < 60) return `hace ${minutes} min`;
  return hours < 24 ? `hace ${hours}h` : `hace ${days}d`;
}

/** Tiempo transcurrido con palabras completas: "hace 5 minutos". */
export function longTimeAgo(timestamp: number): string {
  const { minutes, hours, days } = elapsedSince(timestamp);
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${minutes} minuto${minutes !== 1 ? 's' : ''}`;
  return hours < 24 ? `hace ${hours} hora${hours !== 1 ? 's' : ''}` : `hace ${days} día${days !== 1 ? 's' : ''}`;
}

function elapsedSince(timestamp: number): { minutes: number; hours: number; days: number } {
  const minutes = Math.floor((Date.now() - timestamp) / 60_000);
  return { minutes, hours: Math.floor(minutes / 60), days: Math.floor(minutes / 1440) };
}

/** Botones de página: todas hasta 7; con más, la primera, la última y las vecinas (`-1` es "..."). */
export function runPageNumbers(total: number, current: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const near = [current - 1, current, current + 1].filter((page) => page > 1 && page < total);
  return [1, ...(current > 3 ? [-1] : []), ...near, ...(current < total - 2 ? [-1] : []), total];
}

export const testCaseId = (tc: DetailedTestCase): string => tc.dbId || tc.title;

/** Ejecución antigua, de cuando no se creaba una corrida: se muestra en la lista como si lo fuera. */
export function runFromExecution(exec: ExecutionSummary, testPlanId = '', testPlanTitle = ''): TestRun {
  const { status, total, completed } = testRunProgressOf(exec.statuses);
  return {
    id: exec.id,
    name: exec.huTitle || 'Ejecución',
    huId: exec.huId || '',
    huTitle: exec.huTitle || '',
    testPlanId,
    testPlanTitle,
    status,
    notes: '',
    tags: [],
    milestone: '',
    selectedTestCaseIds: [],
    includeAllTestCases: true,
    totalTestCases: total,
    completedTestCases: completed,
    executionId: exec.id,
    createdAt: exec.createdAt || Date.now(),
    updatedAt: exec.updatedAt || Date.now(),
  };
}

/** La HU con solo los casos elegidos para la corrida. */
export function huForRun(hu: HUData, run: TestRun): HUData {
  if (run.includeAllTestCases || !run.selectedTestCaseIds.length || !hu.detailedTestCases) return hu;
  const selected = new Set(run.selectedTestCaseIds);
  return { ...hu, detailedTestCases: hu.detailedTestCases.filter((tc) => selected.has(testCaseId(tc))) };
}
