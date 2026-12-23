/** Estado del grafo del agente de la HU y dependencias de cada ejecución. */
import { Annotation, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { GatewayChatModel, fromChatMessage, toChatMessage } from './gateway-chat-model';
import { emptyStats } from './agent-kit/create-agent-graph';
import { ScenarioChange } from './hu-scenario-ops';
import type { HuAgentEvent, HuAgentStats, HuCodeAccess } from './hu-agent-runner';
import { compactToolResults } from './hu-agent-runner';
import type { DetailedTestCase } from '@shared/models/hu-data.model';

/** Dependencias de una ejecución (no son estado: no se serializan). */
export interface HuAgentRunContext {
  model: GatewayChatModel;
  tools: unknown[];
  question: string;
  deep: boolean;
  hasCode: boolean;
  startedAt: number;
  pendingBefore: boolean;
  openCode: (() => Promise<HuCodeAccess>) | null;
  /** Acceso al código: se abre una sola vez por pregunta y solo si el modelo lo pide. */
  code?: Promise<HuCodeAccess>;
  isCancelled: () => boolean;
  signal?: AbortSignal;
}

interface FinalAnswer {
  answer: string;
  sources: string[];
}

const replace = <T>(fallback: () => T) => Annotation<T>({ reducer: (_prev: T, next: T) => next, default: fallback });

export const HuAgentState = Annotation.Root({
  /** Conversación que se envía al modelo (se acumula). */
  messages: Annotation<BaseMessage[]>({
    reducer: (prev: BaseMessage[], next: BaseMessage[]) => prev.concat(next),
    default: () => [],
  }),
  step: replace<number>(() => 0),
  plan: replace<string[]>(() => []),
  /** Hechos ya conocidos y vigentes (normalizados): no se vuelven a guardar. */
  knownNotes: replace<string[]>(() => []),
  newNotes: replace<string[]>(() => []),
  baseCases: replace<DetailedTestCase[]>(() => []),
  workingCases: replace<DetailedTestCase[]>(() => []),
  proposedChanges: replace<ScenarioChange[]>(() => []),
  sources: replace<string[]>(() => []),
  toolOutputChars: replace<number>(() => 0),
  textNudged: replace<boolean>(() => false),
  editNudged: replace<boolean>(() => false),
  /** -1: sin pasos extra; ≥0: pasos extra que quedan para emitir una edición pedida. */
  graceLeft: replace<number>(() => -1),
  overBudget: replace<boolean>(() => false),
  inGrace: replace<boolean>(() => false),
  /** Última respuesta del modelo, pendiente de procesar. */
  reply: replace<AIMessage | null>(() => null),
  stats: replace<HuAgentStats>(() => emptyStats()),
  final: replace<FinalAnswer | null>(() => null),
  cancelled: replace<boolean>(() => false),
});

export type HuAgentGraphState = typeof HuAgentState.State;
export type Update = Partial<HuAgentGraphState>;

export const FALLBACK_ANSWER =
  'No logré completar la respuesta dentro del presupuesto. Intenta con una pregunta más concreta (pantalla, campo o criterio).';

export function runContext(config: LangGraphRunnableConfig): HuAgentRunContext {
  return config.configurable?.['run'] as HuAgentRunContext;
}

export function emitter(config: LangGraphRunnableConfig) {
  const ctx = runContext(config);
  return (event: HuAgentEvent) => {
    if (!ctx.isCancelled()) config.writer?.(event);
  };
}

/** Lo que el modelo ve en cada paso: solo los últimos resultados de herramientas viajan completos. */
export function compact(messages: BaseMessage[]): BaseMessage[] {
  return compactToolResults(messages.map(toChatMessage)).map(fromChatMessage);
}
