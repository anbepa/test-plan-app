/** Estado del grafo del Agente de QA y dependencias de cada ejecución. */
import { Annotation, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { QA_AGENT_BUDGET } from '../../config/qa-agent-prompts.config';
import { emptyStats } from '../agent-kit/create-agent-graph';
import { CODE_DOMAIN } from './tools/code.tools';
import { type ToolRegistry } from '../agent-kit/tool-definition';
import type { ApprovalDecision } from '../agent-kit/approval';
import { GatewayChatModel } from '../gateway-chat-model';
import type { HuCodeAccess } from '../hu-agent-runner';
import type {
  QaActionOutcome,
  QaAgentEvent,
  QaPendingAction,
  QaAgentGateway,
  QaAgentStats,
  QaAutomationDraft,
  QaToolContext,
} from './qa-agent.models';

/** Fallos de herramientas en una pregunta: en cuántos pasos (y el último) y el error de cada llamada (nombre + argumentos). */
export interface ToolFailures {
  count: number;
  step?: number;
  calls: Map<string, ToolFailure>;
}

export interface ToolFailure {
  error: string;
  /** Veces que se pidió la misma llamada y no dio resultado. */
  times: number;
}

export interface QaAgentRunContext {
  model: GatewayChatModel;
  registry: ToolRegistry<QaToolContext>;
  toolCtx: QaToolContext;
  question: string;
  startedAt: number;
  /** Tiempo que no cuenta para el límite: el de las herramientas `longRunning`. */
  unmeteredMs: number;
  openCode: QaAgentGateway['openCode'];
  /** Código abierto por HU: se abre una vez por pregunta. */
  code: Map<number | string, Promise<HuCodeAccess>>;
  /** Consultas que fallaron en esta pregunta: las mismas no se repiten. */
  failures: ToolFailures;
  /** Escrituras que no llegaron a la tarjeta (id de la llamada → por qué no se pueden hacer). */
  invalidWrites: Map<string, string>;
  /** Planes y ejecuciones usados en los turnos anteriores (ver qa-agent-refs). */
  refs: readonly string[];
  isCancelled: () => boolean;
  isFinalError: (error: unknown) => boolean;
  signal?: AbortSignal;
  /** Hilo del checkpointer (una pregunta = un hilo). */
  threadId: string;
  /** Clave del límite de escrituras (la conversación). */
  rateKey: string;
  /** Tiempo de trabajo acumulado antes de una pausa (no cuenta la espera del usuario). */
  elapsedMs: number;
}

interface FinalAnswer {
  answer: string;
  sources: string[];
}

const replace = <T>(fallback: () => T) => Annotation<T>({ reducer: (_prev: T, next: T) => next, default: fallback });

export const QaAgentState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (prev: BaseMessage[], next: BaseMessage[]) => prev.concat(next),
    default: () => [],
  }),
  step: replace<number>(() => 0),
  domains: replace<string[]>(() => []),
  workItemId: replace<number | undefined>(() => undefined),
  /** Repo abierto por nombre (sin HU): tiene prioridad sobre la HU para las herramientas de código. */
  codeRepo: replace<string | undefined>(() => undefined),
  plan: replace<string[]>(() => []),
  facts: replace<string[]>(() => []),
  automationDraft: replace<QaAutomationDraft | undefined>(() => undefined),
  sources: replace<string[]>(() => []),
  toolOutputChars: replace<number>(() => 0),
  textNudged: replace<boolean>(() => false),
  overBudget: replace<boolean>(() => false),
  reply: replace<AIMessage | null>(() => null),
  stats: replace<QaAgentStats>(() => emptyStats()),
  final: replace<FinalAnswer | null>(() => null),
  cancelled: replace<boolean>(() => false),
  /** Acciones de escritura del paso actual y la decisión del usuario sobre cada una. */
  pendingActions: replace<QaPendingAction[]>(() => []),
  decisions: replace<ApprovalDecision[]>(() => []),
  /** Resultado de las escrituras de todo el turno. */
  actions: replace<QaActionOutcome[]>(() => []),
});

export type QaAgentGraphState = typeof QaAgentState.State;
export type Update = Partial<QaAgentGraphState>;

export function runContext(config: LangGraphRunnableConfig): QaAgentRunContext {
  return config.configurable?.['run'] as QaAgentRunContext;
}

export function emitter(config: LangGraphRunnableConfig): (event: QaAgentEvent) => void {
  const ctx = runContext(config);
  return (event) => {
    if (!ctx.isCancelled()) config.writer?.(event);
  };
}

/** Presupuesto del turno: automatizar (leer el repo, escribir y validar) necesita más que una consulta. */
export interface QaTurnBudget {
  steps: number;
  chars: number;
  ms: number;
  resultChars: number;
}

export function budgetFor(domains: readonly string[]): QaTurnBudget {
  const b = QA_AGENT_BUDGET;
  return domains.includes('automatizacion')
    ? {
        steps: b.automationSteps,
        chars: b.automationToolOutputChars,
        ms: b.automationDurationMs,
        resultChars: b.automationToolResultChars,
      }
    : domains.includes(CODE_DOMAIN)
      ? {
          steps: b.codeSteps,
          chars: b.codeToolOutputChars,
          ms: b.codeDurationMs,
          resultChars: b.codeToolResultChars,
        }
      : {
          steps: b.maxSteps,
          chars: b.maxToolOutputChars,
          ms: b.maxDurationMs,
          resultChars: b.maxToolResultChars,
        };
}
