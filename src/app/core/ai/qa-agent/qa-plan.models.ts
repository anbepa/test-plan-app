/** Tipos del Agente de QA: planes de la app, escenarios y ejecución manual. */
import type { ScenarioEditResult, ScenarioOp } from '../hu-scenario-ops';
import type { DetailedTestCase } from '@domain/models/hu-data.model';

// ─── Planes de la app ───────────────────────────────────────────────────────

export interface QaAppPlanSummary {
  id: string;
  title: string;
  createdAt?: string;
  userStories: { id: string; customId: string; title: string; testCases: number }[];
}

export interface QaAppTestCase {
  title: string;
  preconditions: string;
  expectedResults: string;
  steps: string[];
}

export interface QaAppUserStory {
  id: string;
  customId: string;
  title: string;
  sprint: string;
  acceptanceCriteria: string;
  testCases: QaAppTestCase[];
}

export interface QaAppPlanDetail {
  id: string;
  title: string;
  cellName?: string;
  userStories: QaAppUserStory[];
}

/** Escenario encontrado por su contenido. `n` es su número (CP) dentro de la HU. */
export interface QaScenarioMatch {
  planId: string;
  planTitle: string;
  huId: string;
  huTitle: string;
  n: number;
  title: string;
}

export interface QaScenarioSearch {
  matches: QaScenarioMatch[];
  total: number;
  /** Escenarios revisados. */
  searched: number;
  /** false: ninguno tiene todas las palabras; van los que tienen más. */
  exact: boolean;
}

export interface QaPlanReader {
  /** Los más recientes que coinciden y cuántos hay en total. */
  searchPlans(term: string): Promise<{ plans: QaAppPlanSummary[]; total: number }>;
  getPlan(id: string): Promise<QaAppPlanDetail | null>;
  /** Busca palabras en título, precondiciones, pasos y resultado de los escenarios de todos sus planes. */
  searchScenarios(text: string): Promise<QaScenarioSearch>;
}

/** Dependencias que reciben las herramientas (ya inyectadas por el servicio). */
// ─── Escenarios y planes de la app (mismo flujo que "Generar planes de prueba") ───

/** Contexto de la generación: solo criterios, o criterios + código de la HU (PRs/commits vinculados). */
export type QaScenarioContext = 'criteria' | 'code';

/** Borrador de escenarios de una HU, aún no guardado en un plan. */
export interface QaScenarioDraft {
  id: string;
  huId: string;
  huTitle: string;
  sprint: string;
  context: QaScenarioContext;
  cases: DetailedTestCase[];
  /** Criterios que quedaron sin escenario. */
  coverageGap: string[];
}

export interface QaSavedPlan {
  planId: string;
  title: string;
  created: boolean;
  userStories: string[];
}

export interface QaScenarioWorkbench {
  generate(
    input: { huId: number; context: QaScenarioContext; instructions?: string },
    progress: (message: string) => void,
  ): Promise<QaScenarioDraft>;
  draft(id: string): QaScenarioDraft | undefined;
  /** Cambia el borrador (en memoria, sin guardar). */
  editDraft(id: string, ops: ScenarioOp[]): ScenarioEditResult;
  /** Guarda los borradores en un plan nuevo o los agrega a uno existente. */
  saveToPlan(input: { draftIds: string[]; planId?: string; title?: string }): Promise<QaSavedPlan>;
  /** Escenarios actuales de una HU guardada en un plan (por id de HU de Azure o id de la app). */
  planScenarios(planId: string, huId: string): Promise<{ huTitle: string; cases: DetailedTestCase[] }>;
  /** Aplica cambios a los escenarios de una HU guardada. `dryRun` solo calcula los cambios. */
  editPlanScenarios(planId: string, huId: string, ops: ScenarioOp[], dryRun?: boolean): Promise<ScenarioEditResult>;
  removeUserStory(planId: string, huId: string): Promise<void>;
}

// ─── Plan: secciones, riesgos y exportación ────────────────────────────────

/** Secciones editables del plan (nombre del campo para el modelo → texto). */
export interface QaPlanSections {
  title?: string;
  cell_name?: string;
  repository_link?: string;
  out_of_scope?: string;
  strategy?: string;
  limitations?: string;
  assumptions?: string;
  team?: string;
}

export interface QaRiskInput {
  probabilidad_de?: string;
  puede_ocurrir?: string;
  lo_que_podria_ocasionar?: string;
  impacto?: number;
  /** 25, 50, 75 o 100. */
  probabilidad?: number;
  escenarios_positivos?: string[];
  escenarios_alternos?: string[];
}

export interface QaPlanDesk {
  /** Texto de las secciones del plan (nombre visible → contenido), con la estrategia de riesgos. */
  readSections(planId: string): Promise<{ label: string; text: string }[]>;
  /** Cambios (antes → después) de las secciones; con dryRun no guarda. */
  updateSections(planId: string, changes: QaPlanSections, dryRun?: boolean): Promise<string[]>;
  /** Estrategia de riesgos resultante y lo que le falta; con dryRun no guarda. */
  updateRisk(planId: string, risk: QaRiskInput, dryRun?: boolean): Promise<{ summary: string; missing: string[] }>;
  /** Descarga en el navegador los escenarios de una HU del plan. */
  exportScenarios(planId: string, huId: string, format: 'docx' | 'pdf' | 'csv'): Promise<string>;
}

// ─── Ejecución manual ───────────────────────────────────────────────────────

export type QaCaseResult = 'pending' | 'in-progress' | 'completed' | 'failed';

export interface QaTestRunSummary {
  id: string;
  name: string;
  status: string;
  huId: string;
  huTitle: string;
  planId: string;
  planTitle: string;
  total: number;
  completed: number;
  /** Escenarios fallidos; sin dato si la corrida no tiene resultados. */
  failed?: number;
  executionId?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Paso de un escenario de la ejecución, con los nombres de sus evidencias. */
export interface QaRunStep {
  n: number;
  action: string;
  evidences: string[];
}

/** Archivo del chat que se guarda como evidencia de un paso. */
export interface QaEvidenceItem {
  file: { name: string; type: string; base64: string };
  kind: 'image' | 'text' | 'table' | 'excel';
  /** Escenario (CPn) y paso, desde 1. */
  case: number;
  step: number;
  description?: string;
  /** Texto: líneas que se guardan. */
  lines?: { from: number; to: number };
  /** Excel: hoja que se guarda. */
  sheet?: string;
}

export interface QaTestRunDetail extends QaTestRunSummary {
  cases: { n: number; title: string; status: QaCaseResult; notes?: string; evidences?: number; steps?: QaRunStep[] }[];
  /** El plan o la HU ya no existen: solo quedan los resultados guardados. */
  orphan?: boolean;
}

/** Pedido a la página para abrir una pantalla de la app ya preparada (p. ej. la carga de evidencias). */
export interface QaHandoff {
  label: string;
  url: string;
  state: Record<string, unknown>;
}

export interface QaExecutionDesk {
  listRuns(huId?: string): Promise<QaTestRunSummary[]>;
  getRun(runId: string): Promise<QaTestRunDetail>;
  createRun(input: {
    planId: string;
    huId: string;
    name: string;
    notes?: string;
    cases?: number[];
  }): Promise<QaTestRunSummary>;
  /** Marca resultados por escenario; con dryRun solo calcula los cambios. */
  updateResults(
    runId: string,
    results: { case: number; status: QaCaseResult; notes?: string }[],
    dryRun?: boolean,
  ): Promise<{ changes: string[]; status: string; completed: number; total: number }>;
  /**
   * Guarda archivos del chat como evidencia de los pasos indicados; con dryRun solo valida y describe
   * dónde quedaría cada uno. `failed` trae los que no se pudieron guardar.
   */
  addEvidence(runId: string, items: QaEvidenceItem[], dryRun?: boolean): Promise<{ saved: string[]; failed: string[] }>;
  /** Prepara la pantalla de la ejecución. */
  runHandoff(runId: string): Promise<QaHandoff>;
  /** Prepara la pantalla de ejecución con la carga de evidencias abierta y el Test Plan de Azure lleno. */
  evidenceHandoff(runId: string, azurePlanId: number): Promise<QaHandoff>;
  /** Lanza el reporte Serenity de la ejecución (pipeline de Azure). */
  generateSerenity(runId: string): Promise<string>;
}
