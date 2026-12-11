import { DEFAULT_STAGE_MODELS, StageModels } from '../services/ai/ai-model-router';

/**
 * Modelos del Modo agente: una corrida crea y publica el plan de pruebas de una
 * HU de punta a punta. Independiente de los modelos del gestor de planes.
 */

export type AgentMode = 'unattended' | 'supervised';

export type AgentRunStatus = 'running' | 'waiting_approval' | 'paused' | 'failed' | 'completed' | 'cancelled';

export type AgentStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'waiting';

export type AgentStepKey =
  | 'hu'
  | 'criteria'
  | 'code'
  | 'scenarios'
  | 'judge'
  | 'approval'
  | 'plan'
  | 'risks'
  | 'sections'
  | 'publish'
  | 'risk_sync'
  | 'matrix'
  | 'verify';

export interface AgentStepDefinition {
  key: AgentStepKey;
  label: string;
  description: string;
  /** Si falla, la corrida sigue (con aviso) en lugar de detenerse. */
  optional?: boolean;
}

/** Orden del flujo (y de los nodos del tablero). */
export const AGENT_STEPS: readonly AgentStepDefinition[] = [
  { key: 'hu', label: 'Importar HU', description: 'Trae título, descripción y criterios de Azure DevOps' },
  { key: 'criteria', label: 'Interpretar criterios', description: 'Normaliza los criterios en una lista CA-xx verificable' },
  { key: 'code', label: 'Contexto de código', description: 'Solo si elegiste "Criterios y código": el agente de código lee los cambios de la HU', optional: true },
  { key: 'scenarios', label: 'Generar escenarios', description: 'Copilot crea los escenarios con pasos y resultado esperado' },
  { key: 'judge', label: 'Juez de cobertura', description: 'Revisa criterio por criterio y completa lo que falte' },
  { key: 'approval', label: 'Aprobación', description: 'Aprobar, rechazar o editar escenarios' },
  { key: 'sections', label: 'Generar secciones generales del plan', description: 'Fuera de alcance, estrategia, limitaciones y supuestos' },
  { key: 'publish', label: 'Asociar plan y publicar en Azure', description: 'Valida el plan (que no esté protegido) y actualiza su descripción y parámetros' },
  // Un solo paso de riesgos: se generan y se crean en el plugin de Riesgos del plan (no van en la descripción).
  { key: 'risks', label: 'Generación de riesgos', description: 'Copilot genera los riesgos y los crea en el plugin de Riesgos del plan' },
  { key: 'matrix', label: 'Generar matriz de ejecución', description: 'Descarga la matriz .docx de los escenarios aprobados para ejecutarlos (la misma de «Exportar como .docx»)', optional: true },
  { key: 'verify', label: 'Verificar', description: 'Relee el plan en Azure y confirma lo publicado' },
];

export interface AgentScenarioStep {
  numero_paso: number;
  accion: string;
}

export type AgentScenarioDecision = 'pending' | 'approved' | 'rejected';

export interface AgentScenario {
  id: string;
  title: string;
  preconditions: string;
  steps: AgentScenarioStep[];
  expectedResults: string;
  coveredCriteria: string[];
  /** Positivo (flujo esperado), negativo (rechazo, error o bloqueo) o ambos (recorre los dos). */
  tipo?: AgentScenarioType;
  decision: AgentScenarioDecision;
}

export type AgentScenarioType = 'positivo' | 'negativo' | 'ambos';

/** Cobertura por criterio contada en código (como «coberturaHU» del MCPSAF). */
export interface AgentCriterionCoverage {
  id: string;
  positivos: number;
  negativos: number;
  sinTipo: number;
}

/** Duda del funcional detectada al interpretar los criterios (antes se perdía). */
export interface AgentCriterionDoubt {
  /** Criterio afectado (CA-xx). */
  id: string;
  question: string;
}

export interface AgentHu {
  id: string;
  title: string;
  sprint: string;
  description: string;
  acceptanceCriteria: string;
}

/** Una evaluación del juez dentro del bucle de autoevaluación (vuelta 0 = evaluación inicial). */
export interface AgentJudgeRound {
  round: number;
  score: number;
  uncovered: string[];
  /** Escenarios agregados antes de esta evaluación. */
  added: number;
  /** Escenarios descartados por duplicados antes de esta evaluación. */
  removed: number;
  /** Escenarios débiles reescritos antes de esta evaluación. */
  fixed?: number;
  /** Línea de tokens de las llamadas de esta vuelta. */
  tokens?: string;
}

export interface AgentJudgeResult {
  score: number;
  uncovered: string[];
  issues: string[];
  repaired: number;
  /** Historial de vueltas del bucle (evaluación inicial + correcciones). */
  rounds?: AgentJudgeRound[];
  /** Por qué terminó el bucle. */
  stopReason?: string;
  /** Escenarios positivos/negativos por criterio al terminar. */
  coverage?: AgentCriterionCoverage[];
  /** Escenarios aprobados que no cubren ningún CA de la HU: bloquean la aprobación automática. */
  outOfScope?: string[];
}

export interface AgentRisk {
  probabilidadDe: string;
  puedeOcurrir: string;
  loQuePodriaOcasionar: string;
  impactLevel: number;
  probabilityLevel: number;
  positiveScenarios: string[];
  alternateScenarios: string[];
}

export interface AgentPlanInfo {
  planId: string;
  title: string;
  state: string;
  areaPath: string;
  /** Enlace para abrir el plan en Azure DevOps. */
  url?: string;
}

export interface AgentSections {
  planTitle: string;
  repositoryLink: string;
  teamContent: string;
  outOfScope: string;
  strategy: string;
  limitations: string;
  assumptions: string;
}

export interface AgentPublishResult {
  /** Descripción que tenía el plan antes de publicar (para poder revertir). */
  previousTitle: string;
  previousDescription: string;
  previousFields: Record<string, unknown>;
  title: string;
  fields: Record<string, string>;
  rev?: number;
}

/** Estado compartido entre pasos; se guarda en agent_runs.context. */
export interface AgentRunContext {
  /** Fuente elegida al iniciar: 'criteria' omite el paso de código. */
  source?: AgentSource;
  hu?: AgentHu;
  criteria?: string;
  /** Clave (criterios de Azure + versión del prompt) con la que se interpretaron los criterios. */
  criteriaKey?: string;
  /** Dudas para el funcional detectadas al interpretar los criterios. */
  criteriaDoubts?: AgentCriterionDoubt[];
  codeContext?: string;
  codeFiles?: string[];
  scope?: string;
  scenarios?: AgentScenario[];
  judge?: AgentJudgeResult;
  plan?: AgentPlanInfo;
  risks?: AgentRisk[];
  sections?: AgentSections;
  publish?: AgentPublishResult;
  riskSync?: AgentRiskSyncResult;
}

export interface AgentStepState {
  key: AgentStepKey;
  status: AgentStepStatus;
  attempt: number;
  summary: string | null;
  log: string[];
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AgentRun {
  id: string;
  huId: string;
  azurePlanId: string;
  mode: AgentMode;
  status: AgentRunStatus;
  currentStep: AgentStepKey | null;
  huTitle: string | null;
  judgeScore: number | null;
  context: AgentRunContext;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  steps: AgentStepState[];
}

/** Datos que pide la Matriz de Riesgos de Azure (pestaña Riesgos). Todos editables en Parámetros. */
export interface RiskMatrixConfig {
  enabled: boolean;
  appCode: string;
  repositoryName: string;
  repositoryTable: string;
  responsible: string;
}

export const EMPTY_RISK_MATRIX: RiskMatrixConfig = {
  enabled: false,
  appCode: '',
  repositoryName: '',
  repositoryTable: '',
  responsible: '',
};

export interface AgentRiskSyncResult {
  created: number;
  skipped: number;
}

/** Parámetros del agente (tabla agent_settings). Nada fijo en el código. */
export interface AgentSettings {
  /** Campos que se escriben en el plan: referenceName de Azure -> valor. */
  fieldValues: Record<string, string>;
  /** Etiquetas legibles de esos campos (solo pantalla). */
  fieldLabels: Record<string, string>;
  /** Planes que el agente nunca modifica. */
  protectedPlanIds: string[];
  autoApproveThreshold: number;
  /** Creación de riesgos en la pestaña Riesgos (columna risk_matrix). */
  riskMatrix: RiskMatrixConfig;
  /** Modelo de Copilot por etapa ('' = el de la conexión). Columna stage_models. */
  stageModels: StageModels;
}

export const EMPTY_AGENT_SETTINGS: AgentSettings = {
  fieldValues: {},
  fieldLabels: {},
  protectedPlanIds: [],
  autoApproveThreshold: 85,
  riskMatrix: { ...EMPTY_RISK_MATRIX },
  stageModels: { ...DEFAULT_STAGE_MODELS },
};

/** Fuente de los escenarios: solo los criterios de la HU, o criterios y el código vinculado. */
export type AgentSource = 'criteria' | 'code';

export interface AgentStartInput {
  huId: string;
  azurePlanId: string;
  mode: AgentMode;
  /** Por omisión, criterios y código (el paso de código se omite solo si la HU no tiene PRs). */
  source?: AgentSource;
}

export function createInitialSteps(): AgentStepState[] {
  return AGENT_STEPS.map((step) => ({
    key: step.key,
    status: 'pending',
    attempt: 0,
    summary: null,
    log: [],
    error: null,
    startedAt: null,
    finishedAt: null,
  }));
}
