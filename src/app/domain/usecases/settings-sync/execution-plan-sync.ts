/**
 * Sincronización Ejecución → Plan de pruebas (HU).
 *
 * Funciones puras (sin Angular ni Supabase) que comparan los escenarios de una
 * ejecución con los casos guardados en la HU y devuelven qué hay que crear,
 * actualizar o eliminar en el plan. Se mantienen aparte para poder probarlas
 * sin levantar la app.
 *
 * Reglas:
 *  - Un escenario de la ejecución se empareja con un caso de la HU por dbId. Si no
 *    tiene dbId (ejecuciones antiguas) o ya no existe en la HU (guardar la matriz
 *    recrea los casos con ids nuevos), por título exacto (normalizado) con un caso
 *    de la HU que aún no esté emparejado.
 *  - Escenario sin pareja → se CREA en la HU.
 *  - Escenario con pareja y diferencias (título, precondiciones, resultado
 *    esperado o pasos) → se ACTUALIZA.
 *  - Caso de la HU eliminado intencionalmente en la ejecución (deletedTestCaseDbIds
 *    o deletedTestCaseTitles) → se ELIMINA de la HU.
 *  - Caso de la HU que simplemente no está en la ejecución (ej. el test run se
 *    creó con un subconjunto de casos) → NO se toca.
 */

export interface SyncStepLike {
  accion: string;
}

export interface SyncExecCaseLike {
  testCaseId: string;
  dbId?: string;
  title: string;
  preconditions?: string;
  expectedResults?: string;
  steps: SyncStepLike[];
}

export interface SyncPlanCaseLike {
  id: string;
  title: string;
  preconditions?: string | null;
  expected_results?: string | null;
  test_case_steps?: { step_number?: number | null; action?: string | null }[];
}

export type SyncChangeKind = 'create' | 'update' | 'delete';

export interface SyncFieldChange {
  field: 'title' | 'preconditions' | 'expectedResults' | 'steps';
  label: string;
  before: string;
  after: string;
}

export interface SyncChange {
  kind: SyncChangeKind;
  /** testCaseId de la ejecución (create/update). */
  execTestCaseId?: string;
  /** id del caso en la HU (update/delete). */
  planCaseId?: string;
  title: string;
  previousTitle?: string;
  fields: SyncFieldChange[];
  stepsCount: number;
  warnings: string[];
  selected: boolean;
}

export interface SyncPreview {
  changes: SyncChange[];
  unchangedCount: number;
  /** Casos de la HU que no forman parte de esta ejecución y no se tocan. */
  notInExecutionCount: number;
}

const PLACEHOLDER_TITLES = ['nuevo escenario'];
const PLACEHOLDER_STEPS = ['nuevo paso'];

export function normalizeText(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .trim();
}

export function normalizeKey(value: string | null | undefined): string {
  return normalizeText(value).toLowerCase().replace(/\s+/g, ' ');
}

/** Pasos válidos (no vacíos) de un escenario de la ejecución. */
export function execStepActions(tc: SyncExecCaseLike): string[] {
  return (tc.steps || []).map((s) => normalizeText(s.accion)).filter((a) => !!a);
}

/** Pasos de un caso de la HU ordenados por número. */
export function planStepActions(tc: SyncPlanCaseLike): string[] {
  return [...(tc.test_case_steps || [])]
    .sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0))
    .map((s) => normalizeText(s.action))
    .filter((a) => !!a);
}

function formatSteps(actions: string[]): string {
  return actions.map((a, i) => `${i + 1}. ${a}`).join('\n');
}

function warningsFor(tc: SyncExecCaseLike): string[] {
  const warnings: string[] = [];
  if (PLACEHOLDER_TITLES.includes(normalizeKey(tc.title))) {
    warnings.push('El título sigue siendo "Nuevo escenario".');
  }
  const actions = execStepActions(tc);
  if (actions.length === 0) {
    warnings.push('No tiene pasos con texto.');
  } else if (actions.some((a) => PLACEHOLDER_STEPS.includes(normalizeKey(a)))) {
    warnings.push('Tiene pasos con el texto "Nuevo paso".');
  }
  return warnings;
}

export interface ExecutionSyncInput {
  testCases: SyncExecCaseLike[];
  deletedTestCaseDbIds?: string[];
  deletedTestCaseTitles?: string[];
}

/**
 * Empareja escenarios de la ejecución con casos de la HU.
 * Devuelve un mapa testCaseId → id del caso en la HU.
 */
export function matchExecutionToPlan(
  execCases: SyncExecCaseLike[],
  planCases: SyncPlanCaseLike[],
): Map<string, string> {
  const result = new Map<string, string>();
  const planIds = new Set(planCases.map((p) => p.id));
  const used = new Set<string>();

  // 1) Por dbId
  for (const tc of execCases) {
    if (tc.dbId && planIds.has(tc.dbId) && !used.has(tc.dbId)) {
      result.set(tc.testCaseId, tc.dbId);
      used.add(tc.dbId);
    }
  }

  // 2) Sin dbId, o con uno que ya no está en la HU: por título con un caso aún libre
  for (const tc of execCases) {
    if (result.has(tc.testCaseId)) continue;
    const key = normalizeKey(tc.title);
    const candidate = planCases.find((p) => !used.has(p.id) && normalizeKey(p.title) === key);
    if (candidate) {
      result.set(tc.testCaseId, candidate.id);
      used.add(candidate.id);
    }
  }

  return result;
}

export function buildSyncPreview(execution: ExecutionSyncInput, planCases: SyncPlanCaseLike[]): SyncPreview {
  const execCases = execution.testCases || [];
  const matches = matchExecutionToPlan(execCases, planCases);
  const planById = new Map(planCases.map((p) => [p.id, p]));
  const matchedPlanIds = new Set(matches.values());

  const changes: SyncChange[] = [];
  let unchangedCount = 0;

  for (const tc of execCases) {
    const planId = matches.get(tc.testCaseId);
    const execActions = execStepActions(tc);

    if (!planId) {
      const fields: SyncFieldChange[] = [
        { field: 'title', label: 'Título', before: '', after: normalizeText(tc.title) },
        { field: 'preconditions', label: 'Precondiciones / datos', before: '', after: normalizeText(tc.preconditions) },
        { field: 'expectedResults', label: 'Resultado esperado', before: '', after: normalizeText(tc.expectedResults) },
        { field: 'steps', label: 'Pasos', before: '', after: formatSteps(execActions) },
      ].filter((f) => !!f.after) as SyncFieldChange[];
      changes.push({
        kind: 'create',
        execTestCaseId: tc.testCaseId,
        title: normalizeText(tc.title),
        fields,
        stepsCount: execActions.length,
        warnings: warningsFor(tc),
        selected: true,
      });
      continue;
    }

    const plan = planById.get(planId)!;
    const planActions = planStepActions(plan);
    const fields: SyncFieldChange[] = [];

    if (normalizeText(plan.title) !== normalizeText(tc.title)) {
      fields.push({
        field: 'title',
        label: 'Título',
        before: normalizeText(plan.title),
        after: normalizeText(tc.title),
      });
    }
    if (normalizeText(plan.preconditions) !== normalizeText(tc.preconditions)) {
      fields.push({
        field: 'preconditions',
        label: 'Precondiciones / datos',
        before: normalizeText(plan.preconditions),
        after: normalizeText(tc.preconditions),
      });
    }
    if (normalizeText(plan.expected_results) !== normalizeText(tc.expectedResults)) {
      fields.push({
        field: 'expectedResults',
        label: 'Resultado esperado',
        before: normalizeText(plan.expected_results),
        after: normalizeText(tc.expectedResults),
      });
    }
    if (JSON.stringify(planActions) !== JSON.stringify(execActions)) {
      fields.push({
        field: 'steps',
        label: 'Pasos',
        before: formatSteps(planActions),
        after: formatSteps(execActions),
      });
    }

    if (fields.length === 0) {
      unchangedCount++;
      continue;
    }

    changes.push({
      kind: 'update',
      execTestCaseId: tc.testCaseId,
      planCaseId: planId,
      title: normalizeText(tc.title),
      previousTitle: normalizeText(plan.title) !== normalizeText(tc.title) ? normalizeText(plan.title) : undefined,
      fields,
      stepsCount: execActions.length,
      warnings: warningsFor(tc),
      selected: true,
    });
  }

  // Eliminaciones intencionales hechas en la ejecución
  const deletedIds = new Set(execution.deletedTestCaseDbIds || []);
  const deletedTitles = new Set((execution.deletedTestCaseTitles || []).map((t) => normalizeKey(t)));
  let notInExecutionCount = 0;

  for (const plan of planCases) {
    if (matchedPlanIds.has(plan.id)) continue;
    const deletedById = deletedIds.has(plan.id);
    // El título solo cuenta para escenarios que se borraron sin dbId (ejecuciones antiguas)
    const deletedByTitle = !deletedById && deletedTitles.has(normalizeKey(plan.title));
    if (deletedById || deletedByTitle) {
      changes.push({
        kind: 'delete',
        planCaseId: plan.id,
        title: normalizeText(plan.title),
        fields: [],
        stepsCount: planStepActions(plan).length,
        warnings: [],
        selected: true,
      });
    } else {
      notInExecutionCount++;
    }
  }

  const order: Record<SyncChangeKind, number> = { update: 0, create: 1, delete: 2 };
  changes.sort((a, b) => order[a.kind] - order[b.kind]);

  return { changes, unchangedCount, notInExecutionCount };
}
