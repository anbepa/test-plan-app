import type { HuAgentGateway, HuCodeAccess } from '../hu-agent-runner';
import type { AgentStats } from '../agent-kit/create-agent-graph';
import type { ApprovalDecision, PendingAction } from '../agent-kit/approval';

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
export interface QaAzureReader {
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
export interface QaToolContext {
  azure: QaAzureReader;
  azureWrite: QaAzureWriter;
  plans: QaPlanReader;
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
