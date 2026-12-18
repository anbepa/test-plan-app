import type { HuAgentGateway, HuCodeAccess } from '../hu-agent-runner';
import type { AgentStats } from '../agent-kit/create-agent-graph';
import type { ApprovalDecision, PendingAction } from '../agent-kit/approval';
import type { ScenarioEditResult, ScenarioOp } from '../hu-scenario-ops';
import type { DetailedTestCase } from '@shared/models/hu-data.model';

/** Tipos del Agente de QA (sin Angular): lo que leen las herramientas y lo que se guarda. */

// ─── Azure DevOps ───────────────────────────────────────────────────────────

export interface QaWorkItemQuery {
  text?: string;
  type?: string;
  state?: string;
  iteration?: string;
  assignedTo?: string;
  top?: number;
}

export interface QaWorkItemSummary {
  id: number;
  title: string;
  type: string;
  state: string;
  assignedTo?: string;
  iteration?: string;
}

export interface QaWorkItemRelation {
  rel: string;
  url: string;
  name?: string;
}

export interface QaWorkItemDetail extends QaWorkItemSummary {
  areaPath?: string;
  description: string;
  acceptanceCriteria: string;
  relations: QaWorkItemRelation[];
  url?: string;
}

export interface QaTestPlanSummary {
  id: number;
  name: string;
  state?: string;
  iteration?: string;
  areaPath?: string;
  owner?: string;
}

export interface QaTestSuite {
  id: number;
  name: string;
  parentId?: number;
  testCases: { id: number; title: string }[];
}

export interface QaTestPlanDetail extends QaTestPlanSummary {
  suites: QaTestSuite[];
}

/** Lecturas de Azure DevOps (las implementa el backend `devops/*`). */
export interface QaPipelineRun {
  id: number;
  number?: string;
  status?: string;
  result?: string;
  reason?: string;
  branch?: string;
  commit?: string;
  started?: string;
  finished?: string;
  pipeline?: { id?: number; name?: string; folder?: string };
  repository?: { id?: string; name?: string; type?: string };
  requestedFor?: string;
  url?: string;
}

export interface QaPipelineDiagnosis {
  project: string;
  build: QaPipelineRun;
  yamlFile?: string;
  stages: { name?: string; state?: string; result?: string | null }[];
  failedSteps: {
    name?: string;
    job?: string;
    result?: string | null;
    logId?: number;
    errors: string[];
    logTail?: string;
  }[];
  warnings: string[];
}

export interface QaReleaseRun {
  id: number;
  name?: string;
  status?: string;
  reason?: string;
  created?: string;
  createdBy?: string;
  pipeline?: { id?: number; name?: string; folder?: string };
  artifact?: { name?: string; version?: string; branch?: string };
  environments: { name?: string; status?: string }[];
  url?: string;
}

export interface QaReleaseDiagnosis {
  project: string;
  release: QaReleaseRun;
  environments: { name?: string; status?: string; failed: boolean }[];
  failedSteps: {
    environment?: string;
    name?: string;
    job?: string;
    result?: string;
    errors: string[];
    logTail?: string;
  }[];
}

export interface QaAzureReader {
  /** Cualquier API de lectura (GET) de la organización: ruta con "_apis/" o URL de la organización. */
  apiGet(route: string): Promise<unknown>;
  /** Consulta WIQL libre (solo SELECT). */
  queryWorkItems(query: string, top?: number): Promise<QaWorkItemSummary[]>;
  pipelineRun(buildId: number, project?: string): Promise<QaPipelineDiagnosis>;
  pipelineRuns(filter: {
    definitionId?: number;
    branch?: string;
    top?: number;
    project?: string;
  }): Promise<{ project: string; builds: QaPipelineRun[] }>;
  /** Pipelines clásicos (Release). */
  releaseRun(releaseId: number, project?: string): Promise<QaReleaseDiagnosis>;
  releaseRuns(filter: { definitionId?: number; top?: number; project?: string }): Promise<{
    project: string;
    releases: QaReleaseRun[];
  }>;
  searchWorkItems(query: QaWorkItemQuery): Promise<QaWorkItemSummary[]>;
  getWorkItem(id: number): Promise<QaWorkItemDetail>;
  searchTestPlans(filter: { name?: string; top?: number; project?: string }): Promise<QaTestPlanSummary[]>;
  getTestPlan(id: number, options: { includeCases: boolean; project?: string }): Promise<QaTestPlanDetail>;
}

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

export interface QaPlanReader {
  searchPlans(term: string): Promise<QaAppPlanSummary[]>;
  getPlan(id: string): Promise<QaAppPlanDetail | null>;
}

// ─── Escrituras en Azure (requieren aprobación) ────────────────────────────

export interface QaCreatedTestPlan {
  id: number;
  name: string;
  rootSuiteId?: number;
  url?: string;
}

/** Escrituras en Azure DevOps (las implementa el backend `devops/*` y los servicios actuales). */
export interface QaAzureWriter {
  createTestPlan(input: {
    name: string;
    areaPath?: string;
    iteration?: string;
    project?: string;
  }): Promise<QaCreatedTestPlan>;
  createTestSuite(input: {
    planId: number;
    name: string;
    parentSuiteId?: number;
    project?: string;
  }): Promise<{ id: number; name: string }>;
  addWorkItemLink(input: { workItemId: number; url: string; comment?: string }): Promise<{ workItemId: number }>;
  updateWorkItemFields(input: {
    workItemId: number;
    fields: Record<string, string>;
  }): Promise<{ workItemId: number; updated: string[] }>;
  /** Sube a Azure el riesgo guardado en la estrategia de riesgos del plan de la app. */
  uploadRiskMatrix(input: { azurePlanId: number; appPlanId: string }): Promise<{ created: number; skipped: number }>;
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

export interface QaToolContext {
  azure: QaAzureReader;
  azureWrite: QaAzureWriter;
  plans: QaPlanReader;
  scenarios: QaScenarioWorkbench;
  /** Avance de herramientas largas (generar escenarios). */
  progress?: (message: string) => void;
}

// ─── Aprobaciones ───────────────────────────────────────────────────────────

/** Acción que espera la decisión del usuario, con lo que muestra la tarjeta. */
export interface QaPendingAction extends PendingAction {
  /** Datos en forma legible (etiqueta → valor), en el orden del esquema. */
  details: { key: string; label: string; value: string; editable: boolean }[];
}

export type QaApprovalDecision = ApprovalDecision;

/** Resultado de una acción aprobada o rechazada (para el chat y la auditoría). */
export interface QaActionOutcome {
  id: string;
  tool: string;
  title: string;
  status: 'executed' | 'failed' | 'rejected' | 'blocked';
  message: string;
}

// ─── Ejecución ──────────────────────────────────────────────────────────────

export interface QaAgentGateway {
  llm: HuAgentGateway['llm'];
  /** Abre el código de una HU (work item). null si no hay acceso a código. */
  openCode: ((workItemId: number) => Promise<HuCodeAccess>) | null;
  tools: QaToolContext;
}

export type QaAgentEvent =
  | { type: 'progress'; message: string }
  | { type: 'tool'; message: string }
  | { type: 'plan'; steps: string[] }
  | { type: 'draft'; text: string }
  | { type: 'note'; note: string }
  | { type: 'domains'; domains: string[] }
  | { type: 'action'; outcome: QaActionOutcome };

export type QaAgentStats = AgentStats;

export interface QaAgentAnswer {
  answer: string;
  sources: string[];
  plan: string[];
  stats: QaAgentStats;
  /** Contexto actualizado de la conversación (hechos, dominios, HU activa). */
  context: QaConversationContext;
  /** Acciones de escritura decididas en este turno. */
  actions?: QaActionOutcome[];
}

/** El grafo se detuvo a esperar la aprobación del usuario. */
export interface QaAgentPause {
  threadId: string;
  actions: QaPendingAction[];
}

export type QaAgentStreamEvent =
  QaAgentEvent | { type: 'done'; result: QaAgentAnswer } | { type: 'approval'; pause: QaAgentPause };

// ─── Conversaciones ─────────────────────────────────────────────────────────

export interface QaAgentTurn {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  plan?: string[];
  sources?: string[];
  stats?: QaAgentStats;
  /** Acciones de escritura del turno (aprobadas, rechazadas, fallidas). */
  actions?: QaActionOutcome[];
}

export interface QaConversationContext {
  facts: string[];
  domains: string[];
  workItemId?: number;
}

export interface QaConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface QaConversation extends QaConversationSummary {
  messages: QaAgentTurn[];
  context: QaConversationContext;
}

export function emptyContext(): QaConversationContext {
  return { facts: [], domains: [] };
}
