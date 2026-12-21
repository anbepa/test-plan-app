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

/** Plan de pruebas como work item (p. ej. «Plan Evidencia Pruebas») que cubre una HU. */
export interface QaHuPlanItem {
  id: number;
  title: string;
  type: string;
  state?: string;
  iteration?: string;
  assignedTo?: string;
  changed?: string;
  mentionsHu: boolean;
  reasons: string[];
  scope?: string;
  url?: string;
}

export interface QaHuTestPlans {
  hu: { id: number; title: string; type: string; project?: string };
  ancestors: { id: number; type: string; title: string }[];
  plans: QaHuPlanItem[];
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
    /** Líneas de error (con contexto) encontradas en todo el log. */
    logHighlights?: string;
    logLines?: number;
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
  environments: { id?: number; name?: string; status?: string; failed: boolean }[];
  focusEnvironmentId?: number;
  failedSteps: {
    environment?: string;
    environmentId?: number;
    phaseId?: number;
    taskId?: number;
    name?: string;
    job?: string;
    result?: string;
    errors: string[];
    logTail?: string;
    /** Líneas de error (con contexto) encontradas en todo el log. */
    logHighlights?: string;
    logLines?: number;
  }[];
  /** Tareas del ambiente (o de todos) en el último intento, para leer el log de cualquiera. */
  tasks?: QaReleaseTaskRef[];
}

export interface QaReleaseTaskRef {
  environment?: string;
  environmentId: number;
  phaseId: number;
  taskId: number;
  name?: string;
  status?: string;
}

export interface QaReleaseLogQuery {
  environmentId: number;
  phaseId: number;
  taskId: number;
  grep?: string;
  start?: number;
  end?: number;
  project?: string;
}

export interface QaReleaseLog {
  project: string;
  totalLines: number;
  text: string;
  tail?: string;
  range?: [number, number];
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
  releaseRun(releaseId: number, project?: string, environmentId?: number): Promise<QaReleaseDiagnosis>;
  /** Log de una tarea de Release: grep, rango de líneas o errores + final. */
  releaseLog(releaseId: number, query: QaReleaseLogQuery): Promise<QaReleaseLog>;
  releaseRuns(filter: { definitionId?: number; top?: number; project?: string }): Promise<{
    project: string;
    releases: QaReleaseRun[];
  }>;
  searchWorkItems(query: QaWorkItemQuery): Promise<QaWorkItemSummary[]>;
  getWorkItem(id: number): Promise<QaWorkItemDetail>;
  searchTestPlans(filter: { name?: string; top?: number; project?: string }): Promise<QaTestPlanSummary[]>;
  getTestPlan(id: number, options: { includeCases: boolean; project?: string }): Promise<QaTestPlanDetail>;
  /** Planes de prueba (work items) que cubren una HU: por texto, por la épica y por relaciones. */
  huTestPlans(huId: number, project?: string): Promise<QaHuTestPlans>;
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

export interface QaGitBranch {
  branch: string;
  from: string;
  commit: string;
}

export interface QaGitChange {
  path: string;
  changeType: 'add' | 'edit' | 'delete';
  content?: string;
}

/** Escrituras en Azure DevOps (las implementa el backend `devops/*` y los servicios actuales). */
export interface QaAzureWriter {
  attachFile(input: { workItemId: number; fileName: string; base64: string; comment?: string }): Promise<{
    workItemId: number;
    url: string;
  }>;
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
  /** Git en Azure Repos (solo ramas feature/*; el backend lo vuelve a validar). */
  createBranch(input: { project: string; repository: string; name: string; from?: string }): Promise<QaGitBranch>;
  pushChanges(input: {
    project: string;
    repository: string;
    branch: string;
    message: string;
    changes: QaGitChange[];
  }): Promise<{ branch: string; commit?: string; files: number }>;
  createPullRequest(input: {
    project: string;
    repository: string;
    source: string;
    target?: string;
    title: string;
    description?: string;
    draft?: boolean;
  }): Promise<{ id: number; source: string; target: string; draft: boolean; url?: string }>;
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
  probabilidad?: number;
  escenarios_positivos?: string[];
  escenarios_alternos?: string[];
}

export interface QaPlanDesk {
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
  executionId?: string;
  updatedAt?: string;
}

export interface QaTestRunDetail extends QaTestRunSummary {
  cases: { n: number; title: string; status: QaCaseResult; notes?: string }[];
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
  /** Prepara la pantalla de ejecución con la carga de evidencias abierta y el Test Plan de Azure lleno. */
  evidenceHandoff(runId: string, azurePlanId: number): Promise<QaHandoff>;
  /** Lanza el reporte Serenity de la ejecución (pipeline de Azure). */
  generateSerenity(runId: string): Promise<string>;
}

// ─── Archivos adjuntos en el chat (no se envían al modelo) ──────────────────

export interface QaChatFile {
  name: string;
  size: number;
  type: string;
  /** Contenido en base64, sin prefijo data:. */
  base64: string;
}

// ─── Automatización (Etapa 8) ───────────────────────────────────────────────

export interface QaAutomationFile {
  path: string;
  content: string;
}

export interface QaAutomationIndex {
  repo: string;
  ref: string;
  root: string;
  files: string[];
  steps: { keyword: string; expression: string; file: string; method?: string }[];
  classes: { fqn: string; name: string; kind: string; file: string }[];
  features: { file: string; name: string; tags: string[]; scenarios: { name: string; tags: string[] }[] }[];
  runners: { file: string; resource: string }[];
}

export interface QaAutomationValidation {
  base: string;
  ok: boolean;
  errors: string[];
  warnings: string[];
  summary: { files: number; features: number; scenarios: number; steps: number; newStepDefinitions: number };
}

export interface QaAutomationBuild {
  id: number;
  number?: string;
  status?: string;
  result?: string;
  branch?: string;
  commit?: string;
  finished?: string;
  url?: string;
}

export interface QaStabilizationRun {
  releaseId: number;
  releaseName?: string;
  build: { id: number; number?: string; commit?: string };
  previousBuildId?: string;
  onlyTag?: string;
  definitionRestored: boolean;
  url?: string;
}

export interface QaStabilizationTests {
  status?: string;
  task?: string;
  taskStatus?: string;
  failed: string[];
  total?: number;
  failedCount?: number;
}

export interface QaStabilizationResult {
  releaseId: number;
  releaseName?: string;
  description?: string;
  url?: string;
  status?: string;
  finished: boolean;
  current: QaStabilizationTests;
  previous?: QaStabilizationTests & { releaseId: number; releaseName?: string };
  comparison?: { newFailures: string[]; alreadyFailing: string[]; fixed: string[] };
}

/** Repositorio de automatización (Serenity BDD + Screenplay) y su pipeline de estabilización. */
export interface QaAutomationDesk {
  automationIndex(ref?: string): Promise<QaAutomationIndex>;
  automationTree(
    dir?: string,
    ref?: string,
    recursive?: boolean,
  ): Promise<{ ref: string; path: string; files: string[]; dirs: string[] }>;
  automationFile(file: string, ref?: string): Promise<{ path: string; ref: string; lines: number; content: string }>;
  validateAutomation(files: QaAutomationFile[], huId?: number): Promise<QaAutomationValidation>;
  automationBuilds(branch: string): Promise<{ branch: string; builds: QaAutomationBuild[] }>;
  stabilizationResult(releaseId: number): Promise<QaStabilizationResult>;
  createAutomationBranch(
    huId: number,
    functionName: string,
  ): Promise<{ branch: string; created: boolean; base: string; url?: string }>;
  commitAutomation(input: { branch: string; message: string; files: QaAutomationFile[]; huId?: number }): Promise<{
    branch: string;
    commit: string;
    files: string[];
    url?: string;
    warnings?: string[];
  }>;
  automationPullRequest(input: {
    branch: string;
    title: string;
    description?: string;
  }): Promise<{ number: number; url?: string; draft: boolean; base: string }>;
  runStabilization(branch: string, buildId?: number, onlyTag?: string): Promise<QaStabilizationRun>;
}

export interface QaToolContext {
  azure: QaAzureReader;
  azureWrite: QaAzureWriter;
  plans: QaPlanReader;
  scenarios: QaScenarioWorkbench;
  planDesk: QaPlanDesk;
  execution: QaExecutionDesk;
  automation: QaAutomationDesk;
  /** Archivos que el usuario adjuntó en el chat (el modelo solo ve nombre, tipo y tamaño). */
  files: () => readonly QaChatFile[];
  /** Pide a la página abrir una pantalla preparada. */
  handoff?: (handoff: QaHandoff) => void;
  /** Avance de herramientas largas (generar escenarios). */
  progress?: (message: string) => void;
}

// ─── Aprobaciones ───────────────────────────────────────────────────────────

/** Acción que espera la decisión del usuario, con lo que muestra la tarjeta. */
export interface QaPendingAction extends PendingAction {
  /** Datos en forma legible (etiqueta → valor), en el orden del esquema. */
  details: { key: string; label: string; value: string; editable: boolean; block?: boolean }[];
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
  /** Abre el código de una HU (id del work item) o de un repo por su nombre. null si no hay acceso a código. */
  openCode: ((scope: number | string) => Promise<HuCodeAccess>) | null;
  tools: QaToolContext;
}

export type QaAgentEvent =
  | { type: 'progress'; message: string }
  | { type: 'tool'; message: string }
  | { type: 'plan'; steps: string[] }
  | { type: 'handoff'; handoff: QaHandoff }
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
  /** Repo abierto por nombre en la conversación (código sin HU). */
  codeRepo?: string;
  /** Última automatización validada en la conversación (para corregirla sin reescribirla). */
  automationDraft?: QaAutomationDraft;
}

export interface QaAutomationDraft {
  huId?: number;
  files: QaAutomationFile[];
  validation?: { ok: boolean; errors: string[] };
  updatedAt: string;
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
