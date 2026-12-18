import { Annotation, END, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { QA_AGENT_BUDGET, QA_AGENT_PROMPTS } from '../../config/qa-agent-prompts.config';
import {
  addUsage,
  createAgentGraph,
  emptyStats,
  isTruncated,
  parseArgs,
  partialAnswer,
  rawCalls,
  recursionLimitFor,
  replyText,
} from '../agent-kit/create-agent-graph';
import { parseToolArgs, toModelTool, type ToolRegistry } from '../agent-kit/tool-definition';
import { GatewayChatModel, PROVIDER_TOOL_CALLS, fromChatMessage, toChatMessage } from '../gateway-chat-model';
import { clip, compactToolResults, joinContinuation, looksLikeIntent } from '../hu-agent-runner';
import type { HuCodeAccess } from '../hu-agent-runner';
import type {
  QaAgentAnswer,
  QaAgentEvent,
  QaAgentGateway,
  QaAgentStats,
  QaAgentTurn,
  QaConversationContext,
  QaToolContext,
} from './qa-agent.models';
import { cleanDomains, createQaToolRegistry, mentionedWorkItemId, routeByKeywords } from './qa-agent-tools';
import { CODE_DOMAIN, CODE_MODEL_TOOLS } from './tools/code.tools';
import { selectDomainsTool } from './tools/common.tools';
import { partialJsonString } from '../chat-stream';
import { runCall } from './qa-agent-calls';

/**
 * Agente de QA como grafo de LangGraph.js (Fase 2: solo lectura).
 *
 *   START → route → agent ─┬─ tools ─┬─ agent | END (answer)
 *                          ├─ text ──┴─ agent | END
 *                          ├─ continue_answer → END
 *                          └─ END
 *
 * `route` elige 1 o 2 dominios (palabras clave o una llamada corta) y `agent` solo ve las
 * herramientas de esos dominios. Las dependencias de la ejecución viajan en `configurable.run`.
 */

export interface QaAgentRunContext {
  model: GatewayChatModel;
  registry: ToolRegistry<QaToolContext>;
  toolCtx: QaToolContext;
  question: string;
  startedAt: number;
  openCode: QaAgentGateway['openCode'];
  /** Código abierto por HU: se abre una vez por pregunta. */
  code: Map<number, Promise<HuCodeAccess>>;
  isCancelled: () => boolean;
  signal?: AbortSignal;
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
  plan: replace<string[]>(() => []),
  facts: replace<string[]>(() => []),
  sources: replace<string[]>(() => []),
  toolOutputChars: replace<number>(() => 0),
  textNudged: replace<boolean>(() => false),
  overBudget: replace<boolean>(() => false),
  reply: replace<AIMessage | null>(() => null),
  stats: replace<QaAgentStats>(() => emptyStats()),
  final: replace<FinalAnswer | null>(() => null),
  cancelled: replace<boolean>(() => false),
});

export type QaAgentGraphState = typeof QaAgentState.State;
type Update = Partial<QaAgentGraphState>;

export function runContext(config: LangGraphRunnableConfig): QaAgentRunContext {
  return config.configurable?.['run'] as QaAgentRunContext;
}

export function emitter(config: LangGraphRunnableConfig): (event: QaAgentEvent) => void {
  const ctx = runContext(config);
  return (event) => {
    if (!ctx.isCancelled()) config.writer?.(event);
  };
}

export function compact(messages: BaseMessage[]): BaseMessage[] {
  return compactToolResults(messages.map(toChatMessage)).map(fromChatMessage);
}

/** Herramientas que ve el modelo: comunes + las de los dominios elegidos (+ código si aplica). */
export function toolsFor(ctx: QaAgentRunContext, domains: readonly string[]): unknown[] {
  const tools: unknown[] = ctx.registry.modelTools(domains);
  return domains.includes(CODE_DOMAIN) && ctx.openCode ? [...tools, ...CODE_MODEL_TOOLS] : tools;
}

export function systemFor(ctx: QaAgentRunContext, domains: readonly string[]): SystemMessage {
  return new SystemMessage(QA_AGENT_PROMPTS.SYSTEM(domains, QA_AGENT_BUDGET.maxSteps, !!ctx.openCode));
}

// ─── Nodos ────────────────────────────────────────────────────────────────────

/** Elige los dominios: palabras clave; si no hay pista, los de la conversación o una llamada corta. */
async function routeNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  let domains = routeByKeywords(ctx.question) ?? (state.domains.length ? state.domains : null);
  let stats = state.stats;
  if (!domains) {
    emit({ type: 'progress', message: 'Eligiendo herramientas…' });
    try {
      const reply = await ctx.model.invoke([new HumanMessage(QA_AGENT_PROMPTS.SELECT_DOMAINS(ctx.question))], {
        tools: [toModelTool(selectDomainsTool)],
        forceTool: selectDomainsTool.name,
        signal: ctx.signal,
      });
      stats = addUsage(stats, reply);
      const call = rawCalls(reply).find((c) => c.function.name === selectDomainsTool.name);
      const parsed = call ? parseToolArgs(selectDomainsTool, parseArgs(call.function.arguments)) : null;
      domains = parsed?.ok ? cleanDomains(parsed.args.domains) : null;
    } catch {
      domains = null;
    }
  }
  const chosen = domains?.length ? domains : ['plan', 'azure'];
  emit({ type: 'domains', domains: chosen });
  const workItemId = mentionedWorkItemId(ctx.question) ?? state.workItemId;
  return { domains: chosen, workItemId, stats };
}

async function agentNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  if (ctx.isCancelled()) return { cancelled: true };
  const step = state.step + 1;
  if (step > QA_AGENT_BUDGET.maxSteps + 1) return { step, final: { answer: QA_AGENT_PROMPTS.FALLBACK, sources: [] } };

  const overBudget =
    step > QA_AGENT_BUDGET.maxSteps ||
    Date.now() - ctx.startedAt > QA_AGENT_BUDGET.maxDurationMs ||
    state.toolOutputChars > QA_AGENT_BUDGET.maxToolOutputChars;
  const added: BaseMessage[] = overBudget ? [new HumanMessage(QA_AGENT_PROMPTS.FORCE_ANSWER)] : [];
  emit({
    type: 'progress',
    message: step === 1 ? 'Pensando…' : overBudget ? 'Redactando la respuesta…' : `Paso ${step}: razonando…`,
  });
  emit({ type: 'draft', text: '' });

  const reply = await ctx.model.invoke([systemFor(ctx, state.domains), ...compact([...state.messages, ...added])], {
    tools: toolsFor(ctx, state.domains),
    forceTool: overBudget ? 'answer' : undefined,
    onText: (draft: string) => emit({ type: 'draft', text: draft }),
    signal: ctx.signal,
  });
  if (ctx.isCancelled()) return { cancelled: true };
  return { step, overBudget, messages: added, reply, stats: addUsage(state.stats, reply) };
}

function textNode(state: QaAgentGraphState): Update {
  const answer = replyText(state.reply!).trim();
  if (answer && (state.overBudget || state.textNudged || !looksLikeIntent(answer))) {
    return { reply: null, final: { answer, sources: [] } };
  }
  if (answer) {
    return {
      textNudged: true,
      reply: null,
      messages: [new AIMessage(answer), new HumanMessage(QA_AGENT_PROMPTS.CONTINUE)],
    };
  }
  return { reply: null, messages: [new HumanMessage(QA_AGENT_PROMPTS.FORCE_ANSWER)] };
}

/** Ejecuta las herramientas pedidas en orden. Ninguna escribe en esta fase. */
async function toolsNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  const reply = state.reply!;
  const calls = rawCalls(reply);
  const messages: BaseMessage[] = [
    new AIMessage({
      content: replyText(reply),
      additional_kwargs: { [PROVIDER_TOOL_CALLS]: calls },
      tool_calls: reply.tool_calls ?? [],
      invalid_tool_calls: reply.invalid_tool_calls ?? [],
    }),
  ];
  const next: Update = {
    reply: null,
    plan: state.plan,
    facts: state.facts,
    domains: state.domains,
    workItemId: state.workItemId,
    stats: { ...state.stats },
  };
  const sources = new Set(state.sources);
  let toolOutputChars = state.toolOutputChars;

  for (const call of calls) {
    const outcome = await runCall(call, { state: { ...state, ...next } as QaAgentGraphState, ctx, emit });
    Object.assign(next, outcome.update);
    outcome.sources?.forEach((s) => s && sources.add(s));
    if (outcome.final) return { ...next, sources: Array.from(sources), final: outcome.final };
    const clipped = clip(outcome.result, QA_AGENT_BUDGET.maxToolResultChars);
    toolOutputChars += clipped.length;
    messages.push(new ToolMessage({ content: clipped, tool_call_id: call.id }));
  }
  return { ...next, messages, toolOutputChars, sources: Array.from(sources) };
}

/** Respuesta larga que se cortó: pide seguir donde quedó, hasta 2 veces. */
async function continueAnswer(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  let full = partialAnswer(state.reply!);
  let stats = state.stats;
  for (let round = 0; round < 2 && !ctx.isCancelled(); round++) {
    emit({ type: 'progress', message: 'La respuesta es larga: continuando donde quedó…' });
    const base = full;
    let reply: AIMessage;
    try {
      reply = await ctx.model.invoke(
        [
          systemFor(ctx, state.domains),
          ...compact(state.messages),
          new AIMessage(full),
          new HumanMessage(QA_AGENT_PROMPTS.CONTINUE_CUT(full.slice(-300))),
        ],
        {
          tools: toolsFor(ctx, state.domains),
          onText: (draft: string) => emit({ type: 'draft', text: joinContinuation(base, draft) }),
          signal: ctx.signal,
        },
      );
    } catch {
      break;
    }
    stats = addUsage(stats, reply);
    const answerCall = rawCalls(reply).find((call) => call.function.name === 'answer');
    const piece = answerCall ? partialJsonString(answerCall.function.arguments || '', 'answer') : replyText(reply);
    if (!piece.trim()) break;
    full = joinContinuation(full, piece);
    if (!isTruncated(reply)) break;
  }
  if (ctx.isCancelled()) return { cancelled: true, stats };
  return { reply: null, stats, final: { answer: full.trim(), sources: [] } };
}

// ─── Grafo ────────────────────────────────────────────────────────────────────

function routeAfterAgent(state: QaAgentGraphState): 'tools' | 'text' | 'continue_answer' | typeof END {
  if (state.cancelled || state.final || !state.reply) return END;
  if (isTruncated(state.reply) && partialAnswer(state.reply).length >= QA_AGENT_BUDGET.minPlainAnswerChars) {
    return 'continue_answer';
  }
  return rawCalls(state.reply).length ? 'tools' : 'text';
}

function routeToAgentOrEnd(state: QaAgentGraphState): 'agent' | typeof END {
  return state.final || state.cancelled ? END : 'agent';
}

export const qaAgentGraph = createAgentGraph({
  name: 'qa-agent',
  state: QaAgentState,
  nodes: { route: routeNode, agent: agentNode, tools: toolsNode, text: textNode, continueAnswer },
  routeAfterAgent,
  routeToAgentOrEnd,
});

const RECURSION_LIMIT = recursionLimitFor(QA_AGENT_BUDGET.maxSteps, 1);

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

/** Responde un pedido con el grafo. Devuelve null si se cancela. */
export async function runQaAgentGraph(
  gateway: QaAgentGateway,
  question: string,
  conversation: { messages: readonly QaAgentTurn[]; context: QaConversationContext },
  hooks: { emit: (event: QaAgentEvent) => void; isCancelled: () => boolean },
): Promise<QaAgentAnswer | null> {
  const { emit, isCancelled } = hooks;
  const { context } = conversation;
  const contextText = QA_AGENT_PROMPTS.CONTEXT(context.facts);
  const initial: BaseMessage[] = [
    ...(contextText ? [new HumanMessage(contextText), new AIMessage('Entendido.')] : []),
    ...historyMessages(conversation.messages),
    new HumanMessage(question.trim()),
  ];
  const abort = new AbortController();
  const watch = setInterval(() => isCancelled() && abort.abort(), 200);
  const ctx: QaAgentRunContext = {
    model: new GatewayChatModel(gateway.llm),
    registry: createQaToolRegistry(),
    toolCtx: gateway.tools,
    question,
    startedAt: Date.now(),
    openCode: gateway.openCode,
    code: new Map(),
    isCancelled,
    signal: abort.signal,
  };
  const input = { messages: initial, domains: context.domains, facts: context.facts, workItemId: context.workItemId };

  let last: QaAgentGraphState | null = null;
  try {
    last = await streamGraph(input, ctx, emit);
  } catch (error) {
    if (isCancelled()) return null;
    throw error;
  } finally {
    clearInterval(watch);
  }

  if (!last || last.cancelled || isCancelled()) return null;
  return toAnswer(last, ctx.startedAt);
}

async function streamGraph(
  input: Partial<QaAgentGraphState>,
  ctx: QaAgentRunContext,
  emit: (event: QaAgentEvent) => void,
): Promise<QaAgentGraphState | null> {
  let last: QaAgentGraphState | null = null;
  const stream = await qaAgentGraph.stream(input, {
    configurable: { run: ctx },
    streamMode: ['custom', 'values'],
    recursionLimit: RECURSION_LIMIT,
    signal: ctx.signal,
  });
  for await (const [mode, chunk] of stream as AsyncIterable<[string, unknown]>) {
    if (mode === 'custom') {
      if (!ctx.isCancelled()) emit(chunk as QaAgentEvent);
    } else last = chunk as QaAgentGraphState;
  }
  return last;
}

function toAnswer(last: QaAgentGraphState, startedAt: number): QaAgentAnswer {
  const final = last.final ?? { answer: QA_AGENT_PROMPTS.FALLBACK, sources: [] };
  return {
    answer: final.answer.trim(),
    sources: Array.from(new Set([...last.sources, ...final.sources])).slice(0, 20),
    plan: last.plan,
    stats: { ...last.stats, durationMs: Date.now() - startedAt },
    context: { facts: last.facts, domains: last.domains, ...(last.workItemId ? { workItemId: last.workItemId } : {}) },
  };
}
