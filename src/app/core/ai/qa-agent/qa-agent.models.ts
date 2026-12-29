import type { HuAgentGateway, HuCodeAccess } from '../hu-agent-runner';
import type { AgentStats } from '../agent-kit/create-agent-graph';
import type { ApprovalDecision, PendingAction } from '../agent-kit/approval';
import { type QaAutomationDesk, type QaAutomationFile } from './qa-automation.models';
import { type QaAzureReader, type QaAzureWriter } from './qa-azure.models';
import {
  type QaExecutionDesk,
  type QaHandoff,
  type QaPlanDesk,
  type QaPlanReader,
  type QaScenarioWorkbench,
} from './qa-plan.models';

export {
  type QaWorkItemQuery,
  type QaWorkItemList,
  type QaWorkItemDetail,
  type QaTestPlanSummary,
  type QaHuPlanItem,
  type QaHuTestPlans,
  type QaTestPlanDetail,
  type QaPipelineRun,
  type QaPipelineDiagnosis,
  type QaReleaseRun,
  type QaRunFilter,
  type QaRunList,
  type QaReleaseDiagnosis,
  type QaReleaseLogQuery,
  type QaReleaseLog,
  type QaAzureReader,
  type QaCreatedTestPlan,
  type QaGitBranch,
  type QaGitChange,
  type QaAzureWriter,
} from './qa-azure.models';
export {
  type QaAppPlanSummary,
  type QaAppUserStory,
  type QaAppPlanDetail,
  type QaPlanReader,
  type QaScenarioMatch,
  type QaScenarioSearch,
  type QaScenarioContext,
  type QaScenarioDraft,
  type QaSavedPlan,
  type QaScenarioWorkbench,
  type QaPlanSections,
  type QaRiskInput,
  type QaPlanDesk,
  type QaCaseResult,
  type QaTestRunSummary,
  type QaTestRunDetail,
  type QaRunStep,
  type QaEvidenceItem,
  type QaHandoff,
  type QaExecutionDesk,
} from './qa-plan.models';
export {
  type QaAutomationFile,
  type QaAutomationIndex,
  type QaAutomationValidation,
  type QaAutomationBuild,
  type QaStabilizationRun,
  type QaStabilizationResult,
  type QaStabilizationTests,
  type QaAutomationDesk,
} from './qa-automation.models';

// ─── Archivos adjuntos en el chat (no se envían al modelo) ──────────────────

export interface QaChatFile {
  name: string;
  size: number;
  type: string;
  /** Contenido en base64, sin prefijo data:. */
  base64: string;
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
  /** Errores con los que no tiene sentido seguir la pregunta (cupo, tiempo agotado de Copilot). */
  isFinalError?: (error: unknown) => boolean;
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
  /** Planes y ejecuciones que el agente ya usó, con su id («plan de la app <uuid> «título»»). */
  refs?: string[];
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
