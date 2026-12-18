import type { HuAgentGateway, HuCodeAccess } from '../hu-agent-runner';
import type { AgentStats } from '../agent-kit/create-agent-graph';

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

/** Dependencias que reciben las herramientas (ya inyectadas por el servicio). */
export interface QaToolContext {
  azure: QaAzureReader;
  plans: QaPlanReader;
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
  | { type: 'domains'; domains: string[] };

export type QaAgentStats = AgentStats;

export interface QaAgentAnswer {
  answer: string;
  sources: string[];
  plan: string[];
  stats: QaAgentStats;
  /** Contexto actualizado de la conversación (hechos, dominios, HU activa). */
  context: QaConversationContext;
}

export type QaAgentStreamEvent = QaAgentEvent | { type: 'done'; result: QaAgentAnswer };

// ─── Conversaciones ─────────────────────────────────────────────────────────

export interface QaAgentTurn {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  plan?: string[];
  sources?: string[];
  stats?: QaAgentStats;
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
