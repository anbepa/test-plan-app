/** Tipos del Agente de QA: lectura y escritura en Azure DevOps. */

/** Tipos del Agente de QA (sin Angular): lo que leen las herramientas y lo que se guarda. */

// ─── Azure DevOps ───────────────────────────────────────────────────────────

export interface QaWorkItemQuery {
  text?: string;
  type?: string;
  state?: string;
  iteration?: string;
  assignedTo?: string;
  /** Área (ruta completa o su nombre). */
  area?: string;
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

/** Resultado de una búsqueda: los listados y cuántos hay en total. */
export interface QaWorkItemList {
  items: QaWorkItemSummary[];
  /** Falta si Azure no pudo contarlos. */
  total?: number;
  byState?: Record<string, number>;
  note?: string;
}

export interface QaWorkItemRelation {
  rel: string;
  url: string;
  name?: string;
  /** El work item enlazado (no viene en links, adjuntos ni PRs). */
  item?: QaWorkItemSummary;
}

export interface QaWorkItemDetail extends QaWorkItemSummary {
  areaPath?: string;
  /** Etiquetas separadas por «;». */
  tags?: string;
  priority?: string;
  createdBy?: string;
  createdAt?: string;
  changedAt?: string;
  stateChangedAt?: string;
  closedAt?: string;
  description: string;
  acceptanceCriteria: string;
  relations: QaWorkItemRelation[];
  url?: string;
}

export interface QaTestPlanSummary {
  id: number;
  name: string;
  project?: string;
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
  /** Proyecto de Azure DevOps, en las listas de varios pipelines. */
  project?: string;
}

export interface QaPipelineDiagnosis {
  project: string;
  build: QaPipelineRun;
  yamlFile?: string;
  /** Por qué la ejecución falló sin arrancar (p. ej. YAML no válido). */
  validationErrors?: string[];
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

/** Qué ejecuciones listar (de build o de Release). */
export interface QaRunFilter {
  definitionId?: number;
  branch?: string;
  top?: number;
  project?: string;
  result?: string;
  /** Solo las de los últimos días. */
  days?: number;
  /** Solo las que lanzó el usuario. */
  mine?: boolean;
}

export interface QaRunList {
  /** Proyectos consultados. */
  project: string;
  /** Proyectos que no respondieron: la lista está incompleta. */
  unavailable?: string[];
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
  project?: string;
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
  queryWorkItems(query: string, top?: number): Promise<QaWorkItemList>;
  pipelineRun(buildId: number, project?: string): Promise<QaPipelineDiagnosis>;
  pipelineRuns(filter: QaRunFilter): Promise<QaRunList & { builds: QaPipelineRun[] }>;
  /** Pipelines clásicos (Release). */
  releaseRun(releaseId: number, project?: string, environmentId?: number): Promise<QaReleaseDiagnosis>;
  /** Log de una tarea de Release: grep, rango de líneas o errores + final. */
  releaseLog(releaseId: number, query: QaReleaseLogQuery): Promise<QaReleaseLog>;
  releaseRuns(filter: QaRunFilter): Promise<QaRunList & { releases: QaReleaseRun[] }>;
  searchWorkItems(query: QaWorkItemQuery): Promise<QaWorkItemList>;
  getWorkItem(id: number): Promise<QaWorkItemDetail>;
  searchTestPlans(filter: { name?: string; top?: number; project?: string }): Promise<QaTestPlanSummary[]>;
  getTestPlan(id: number, options: { includeCases: boolean; project?: string }): Promise<QaTestPlanDetail>;
  /** Planes de prueba (work items) que cubren una HU: por texto, por la épica y por relaciones. */
  huTestPlans(huId: number, project?: string): Promise<QaHuTestPlans>;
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
