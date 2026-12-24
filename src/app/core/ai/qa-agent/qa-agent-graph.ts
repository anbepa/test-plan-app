/**
 * Agente de QA como grafo de LangGraph.js.
 *
 *   START → route → agent ─┬─ tools ───────────────┬─ agent | END (answer)
 *                          ├─ approval ⏸ → tools ─┘   (escrituras: espera la decisión del usuario)
 *                          ├─ text ──── agent | END
 *                          ├─ continue_answer → END
 *                          └─ END
 *
 * El grafo se detiene ANTES de `approval` (`interruptBefore`, checkpointer en memoria). Al
 * reanudar, las decisiones del usuario se guardan en el estado (`updateState`) y sigue a `tools`.
 * Las escrituras solo se ejecutan con una decisión aprobada para esos argumentos exactos: el
 * control está en el código, no en el prompt.
 *
 * `route` elige 1 o 2 dominios (palabras clave o una llamada corta) y `agent` solo ve las
 * herramientas de esos dominios. Las dependencias de la ejecución viajan en `configurable.run`.
 */
import { END, MemorySaver } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, HumanMessage } from '@langchain/core/messages';
import { isQuotaError } from '../ai-quota';
import { QA_AGENT_BUDGET, QA_AGENT_PROMPTS } from '../../config/qa-agent-prompts.config';
import {
  createAgentGraph,
  isTruncated,
  partialAnswer,
  rawCalls,
  recursionLimitFor,
} from '../agent-kit/create-agent-graph';
import type { ApprovalDecision } from '../agent-kit/approval';
import { GatewayChatModel } from '../gateway-chat-model';
import { clip } from '../hu-agent-runner';
import type {
  QaAgentAnswer,
  QaAgentEvent,
  QaAgentPause,
  QaPendingAction,
  QaAgentGateway,
  QaAgentTurn,
  QaConversationContext,
} from './qa-agent.models';
import { createQaToolRegistry } from './qa-agent-tools';
import { draftContext } from './qa-agent-draft';
import { agentNode, approvalNode, continueAnswer, routeNode, textNode, toolsNode } from './qa-agent-nodes';
import { type QaAgentGraphState, type QaAgentRunContext, QaAgentState } from './qa-agent-state';

export {
  budgetFor,
  type QaAgentRunContext,
  QaAgentState,
  type QaAgentGraphState,
  runContext,
  emitter,
  compact,
  type QaTurnBudget,
} from './qa-agent-state';
export { toolsFor, stepsFor, systemFor, needsWriteNudge } from './qa-agent-nodes';

// ─── Grafo ────────────────────────────────────────────────────────────────────

function routeAfterAgent(state: QaAgentGraphState): 'tools' | 'approval' | 'text' | 'continue_answer' | typeof END {
  if (state.cancelled || state.final || !state.reply) return END;
  if (isTruncated(state.reply) && partialAnswer(state.reply).length >= QA_AGENT_BUDGET.minPlainAnswerChars) {
    return 'continue_answer';
  }
  if (!rawCalls(state.reply).length) return 'text';
  return state.pendingActions.length ? 'approval' : 'tools';
}

/** Estados guardados de las preguntas en curso (en memoria: si se recarga la página, vencen). */
const checkpointer = new MemorySaver();

function routeToAgentOrEnd(state: QaAgentGraphState): 'agent' | typeof END {
  return state.final || state.cancelled ? END : 'agent';
}

export const qaAgentGraph = createAgentGraph({
  name: 'qa-agent',
  state: QaAgentState,
  nodes: {
    route: routeNode,
    agent: agentNode,
    tools: toolsNode,
    text: textNode,
    continueAnswer,
    approval: approvalNode,
  },
  routeAfterAgent,
  routeToAgentOrEnd,
  routeAfterApproval: () => 'tools',
  checkpointer,
  interruptBefore: ['approval'],
});

const RECURSION_LIMIT = recursionLimitFor(Math.max(QA_AGENT_BUDGET.maxSteps, QA_AGENT_BUDGET.automationSteps), 1);

/** Turnos anteriores que viajan al modelo (recortados). */
function historyMessages(history: readonly QaAgentTurn[]): BaseMessage[] {
  return history
    .slice(-QA_AGENT_BUDGET.historyTurns * 2)
    .map((turn) =>
      turn.role === 'user'
        ? new HumanMessage(clip(turn.content, QA_AGENT_BUDGET.historyChars))
        : new AIMessage(clip(turn.content, QA_AGENT_BUDGET.historyChars)),
    );
}

/** Lo que devuelve una ejecución: la respuesta final o una pausa para aprobar escrituras. */
export type QaRunOutcome = { kind: 'answer'; answer: QaAgentAnswer } | { kind: 'pause'; pause: QaAgentPause };

/** Una pausa sin decisión vence a los 30 minutos. */
export const APPROVAL_TTL_MS = 30 * 60_000;
export const APPROVAL_EXPIRED =
  'La aprobación venció (pasó mucho tiempo o se recargó la página). Vuelve a pedirlo y te muestro las acciones de nuevo.';

interface PausedRun {
  ctx: QaAgentRunContext;
  pausedAt: number;
}

const paused = new Map<string, PausedRun>();

interface RunHooks {
  emit: (event: QaAgentEvent) => void;
  isCancelled: () => boolean;
}

/** Responde un pedido con el grafo. Devuelve null si se cancela o si quedó esperando una aprobación. */
export async function runQaAgentGraph(
  gateway: QaAgentGateway,
  question: string,
  conversation: { id?: string; messages: readonly QaAgentTurn[]; context: QaConversationContext },
  hooks: RunHooks,
): Promise<QaAgentAnswer | null> {
  const outcome = await startQaAgentGraph(gateway, question, conversation, hooks);
  return outcome?.kind === 'answer' ? outcome.answer : null;
}

/** Empieza una pregunta: termina con la respuesta, con una pausa para aprobar o null si se cancela. */
export async function startQaAgentGraph(
  gateway: QaAgentGateway,
  question: string,
  conversation: { id?: string; messages: readonly QaAgentTurn[]; context: QaConversationContext },
  hooks: RunHooks,
): Promise<QaRunOutcome | null> {
  const { context } = conversation;
  const contextText = [QA_AGENT_PROMPTS.CONTEXT(context.facts), draftContext(context.automationDraft)]
    .filter(Boolean)
    .join('\n\n');
  const initial: BaseMessage[] = [
    ...(contextText ? [new HumanMessage(contextText), new AIMessage('Entendido.')] : []),
    ...historyMessages(conversation.messages),
    new HumanMessage(question.trim()),
  ];
  const threadId = `qa-${newId()}`;
  const ctx: QaAgentRunContext = {
    model: new GatewayChatModel(gateway.llm),
    registry: createQaToolRegistry(),
    toolCtx: gateway.tools,
    question,
    startedAt: Date.now(),
    unmeteredMs: 0,
    openCode: gateway.openCode,
    isFinalError: gateway.isFinalError ?? isQuotaError,
    code: new Map(),
    isCancelled: hooks.isCancelled,
    threadId,
    rateKey: conversation.id || threadId,
    elapsedMs: 0,
  };
  const input = {
    messages: initial,
    domains: context.domains,
    facts: context.facts,
    workItemId: context.workItemId,
    codeRepo: context.codeRepo,
    automationDraft: context.automationDraft,
  };
  return execute(input, ctx, hooks);
}

/** Reanuda una pregunta detenida con las decisiones del usuario sobre cada acción. */
export async function resumeQaAgentGraph(
  threadId: string,
  decisions: ApprovalDecision[],
  hooks: RunHooks,
): Promise<QaRunOutcome | null> {
  const run = paused.get(threadId);
  paused.delete(threadId);
  if (!run || Date.now() - run.pausedAt > APPROVAL_TTL_MS) {
    await forget(threadId);
    throw new Error(APPROVAL_EXPIRED);
  }
  const ctx = run.ctx;
  ctx.isCancelled = hooks.isCancelled;
  ctx.startedAt = Date.now() - ctx.elapsedMs;
  await qaAgentGraph.updateState({ configurable: { thread_id: threadId } }, { decisions });
  return execute(null, ctx, hooks);
}

/** Descarta una pregunta detenida (el usuario la canceló o empezó otra). */
export async function discardQaAgentThread(threadId: string): Promise<void> {
  paused.delete(threadId);
  await forget(threadId);
}

/** ¿Sigue disponible la pausa? (para mostrar la tarjeta como vencida si no). */
export function isQaAgentThreadPaused(threadId: string): boolean {
  const run = paused.get(threadId);
  return !!run && Date.now() - run.pausedAt <= APPROVAL_TTL_MS;
}

async function execute(
  input: Partial<QaAgentGraphState> | null,
  ctx: QaAgentRunContext,
  hooks: RunHooks,
): Promise<QaRunOutcome | null> {
  const abort = new AbortController();
  ctx.signal = abort.signal;
  const watch = setInterval(() => hooks.isCancelled() && abort.abort(), 200);
  let result: StreamResult;
  try {
    result = await streamGraph(input, ctx, hooks.emit);
  } catch (error) {
    await forget(ctx.threadId);
    if (hooks.isCancelled()) return null;
    throw error;
  } finally {
    clearInterval(watch);
  }

  if (result.interrupt && !hooks.isCancelled()) {
    ctx.elapsedMs = Date.now() - ctx.startedAt;
    paused.set(ctx.threadId, { ctx, pausedAt: Date.now() });
    return { kind: 'pause', pause: { threadId: ctx.threadId, actions: result.interrupt } };
  }
  await forget(ctx.threadId);
  const last = result.last;
  if (!last || last.cancelled || hooks.isCancelled()) return null;
  return { kind: 'answer', answer: toAnswer(last, ctx.startedAt) };
}

function forget(threadId: string): Promise<void> {
  return checkpointer.deleteThread(threadId).catch(() => undefined);
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

interface StreamResult {
  last: QaAgentGraphState | null;
  interrupt: QaPendingAction[] | null;
}

async function streamGraph(
  input: Partial<QaAgentGraphState> | null,
  ctx: QaAgentRunContext,
  emit: (event: QaAgentEvent) => void,
): Promise<StreamResult> {
  const result: StreamResult = { last: null, interrupt: null };
  const stream = await qaAgentGraph.stream(input, {
    configurable: { run: ctx, thread_id: ctx.threadId },
    streamMode: ['custom', 'values'],
    recursionLimit: RECURSION_LIMIT,
    signal: ctx.signal,
  });
  for await (const [mode, chunk] of stream as AsyncIterable<[string, unknown]>) {
    if (mode === 'custom') {
      if (!ctx.isCancelled()) emit(chunk as QaAgentEvent);
      continue;
    }
    // Pausa antes de `approval`: las acciones pendientes ya están en el último estado.
    if ('__interrupt__' in (chunk as object)) result.interrupt = result.last?.pendingActions ?? [];
    else result.last = chunk as QaAgentGraphState;
  }
  return result;
}

function toAnswer(last: QaAgentGraphState, startedAt: number): QaAgentAnswer {
  const final = last.final ?? { answer: QA_AGENT_PROMPTS.FALLBACK, sources: [] };
  return {
    answer: final.answer.trim(),
    sources: Array.from(new Set([...last.sources, ...final.sources])).slice(0, 20),
    plan: last.plan,
    stats: { ...last.stats, durationMs: Date.now() - startedAt },
    context: {
      facts: last.facts,
      domains: last.domains,
      ...(last.workItemId ? { workItemId: last.workItemId } : {}),
      ...(last.codeRepo ? { codeRepo: last.codeRepo } : {}),
      ...(last.automationDraft ? { automationDraft: last.automationDraft } : {}),
    },
    actions: last.actions,
  };
}
