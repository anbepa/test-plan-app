import { isQuotaError } from '../ai-quota';
import { Annotation, END, MemorySaver, type LangGraphRunnableConfig } from '@langchain/langgraph';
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
import type { ApprovalDecision } from '../agent-kit/approval';
import { GatewayChatModel, PROVIDER_TOOL_CALLS, fromChatMessage, toChatMessage } from '../gateway-chat-model';
import { clip, compactToolResults, joinContinuation, looksLikeIntent } from '../hu-agent-runner';
import type { HuCodeAccess } from '../hu-agent-runner';
import type {
  QaActionOutcome,
  QaAgentAnswer,
  QaAgentEvent,
  QaAgentPause,
  QaPendingAction,
  QaAgentGateway,
  QaAgentStats,
  QaAutomationDraft,
  QaAgentTurn,
  QaConversationContext,
  QaToolContext,
} from './qa-agent.models';
import { cleanDomains, createQaToolRegistry, mentionedWorkItemId, routeByKeywords } from './qa-agent-tools';
import { CODE_DOMAIN, CODE_MODEL_TOOLS, OPEN_REPO_TOOL } from './tools/code.tools';
import { mentionedRepo } from './code-repo';
import { selectDomainsTool } from './tools/common.tools';
import { partialJsonString } from '../chat-stream';
import { freshStatusTool, needsFreshStatus, pendingActionsFor, runCall } from './qa-agent-calls';
import { draftContext, withDraftCalls } from './qa-agent-draft';
import { AUTOMATION_DOMAIN } from './tools/automation.tools';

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

export interface QaAgentRunContext {
  model: GatewayChatModel;
  registry: ToolRegistry<QaToolContext>;
  toolCtx: QaToolContext;
  question: string;
  startedAt: number;
  openCode: QaAgentGateway['openCode'];
  /** Código abierto por HU: se abre una vez por pregunta. */
  code: Map<number | string, Promise<HuCodeAccess>>;
  isCancelled: () => boolean;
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

export function compact(messages: BaseMessage[], domains: readonly string[] = []): BaseMessage[] {
  const b = budgetFor(domains);
  return compactToolResults(messages.map(toChatMessage), b.keepResults, b.oldResultChars).map(fromChatMessage);
}

/** Herramientas que ve el modelo: comunes + las de los dominios elegidos (+ código si aplica). */
export function toolsFor(ctx: QaAgentRunContext, domains: readonly string[]): unknown[] {
  const tools: unknown[] = ctx.registry.modelTools(domains);
  return domains.includes(CODE_DOMAIN) && ctx.openCode ? [...tools, OPEN_REPO_TOOL, ...CODE_MODEL_TOOLS] : tools;
}

/** Presupuesto del turno: automatizar (leer el repo, escribir y validar) necesita más que una consulta. */
export interface QaTurnBudget {
  steps: number;
  chars: number;
  ms: number;
  resultChars: number;
  keepResults: number;
  oldResultChars: number;
}

export function budgetFor(domains: readonly string[]): QaTurnBudget {
  const b = QA_AGENT_BUDGET;
  return domains.includes('automatizacion')
    ? {
        steps: b.automationSteps,
        chars: b.automationToolOutputChars,
        ms: b.automationDurationMs,
        resultChars: b.automationToolResultChars,
        keepResults: b.automationKeepToolResults,
        oldResultChars: b.automationOldToolResultChars,
      }
    : domains.includes(CODE_DOMAIN)
      ? {
          steps: b.codeSteps,
          chars: b.codeToolOutputChars,
          ms: b.codeDurationMs,
          resultChars: b.codeToolResultChars,
          keepResults: b.codeKeepToolResults,
          oldResultChars: b.codeOldToolResultChars,
        }
      : {
          steps: b.maxSteps,
          chars: b.maxToolOutputChars,
          ms: b.maxDurationMs,
          resultChars: b.maxToolResultChars,
          keepResults: b.keepRecentToolResults,
          oldResultChars: b.oldToolResultChars,
        };
}

export function stepsFor(domains: readonly string[]): number {
  return budgetFor(domains).steps;
}

export function systemFor(ctx: QaAgentRunContext, domains: readonly string[]): SystemMessage {
  return new SystemMessage(QA_AGENT_PROMPTS.SYSTEM(domains, stepsFor(domains), !!ctx.openCode));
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
    } catch (error: unknown) {
      if (isQuotaError(error)) throw error;
      domains = null;
    }
  }
  const picked = domains?.length ? domains : ['plan', 'azure'];
  // Con un borrador de automatización en curso, el dominio sigue activo aunque el mensaje no lo nombre.
  const chosen =
    state.automationDraft?.files.length && !picked.includes(AUTOMATION_DOMAIN)
      ? cleanDomains([AUTOMATION_DOMAIN, ...picked])
      : picked;
  emit({ type: 'domains', domains: chosen });
  const mentionedHu = mentionedWorkItemId(ctx.question);
  const workItemId = mentionedHu ?? state.workItemId;
  // Un repo nombrado en el pedido se abre por nombre; nombrar solo una HU vuelve al código de la HU.
  const codeRepo = mentionedRepo(ctx.question) ?? (mentionedHu ? undefined : state.codeRepo);
  return { domains: chosen, workItemId, codeRepo, stats };
}

/**
 * Al automatizar, el modelo tiende a seguir leyendo el repo hasta agotar los pasos: pasado un tercio
 * del presupuesto sin haber validado nada, se le pide (una vez) que escriba y valide con lo que tiene.
 */
export function needsWriteNudge(state: Pick<QaAgentGraphState, 'domains' | 'messages'>, step: number): boolean {
  if (!state.domains.includes('automatizacion')) return false;
  if (step < Math.ceil(stepsFor(state.domains) / 3)) return false;
  return !state.messages.some((m) => {
    const content = typeof m.content === 'string' ? m.content : '';
    if (content === QA_AGENT_PROMPTS.AUTOMATION_WRITE_NOW) return true;
    const calls = (m as { tool_calls?: { name?: string }[] }).tool_calls ?? [];
    return calls.some((c) => c.name === 'validate_automation' || c.name === 'commit_automation');
  });
}

/** Justo después del aviso FRESH_STATUS, la herramienta de estado que el modelo debe llamar. */
function forcedStatusTool(state: QaAgentGraphState, question: string, tools: unknown[]): string | undefined {
  const last = state.messages[state.messages.length - 1];
  if (!last || last.content !== QA_AGENT_PROMPTS.FRESH_STATUS) return undefined;
  const names = (tools as { function?: { name?: string } }[]).map((t) => t.function?.name ?? '');
  return freshStatusTool(question, names);
}

/** Dominios donde el modelo razona aunque «Profundo» esté apagado: escribir/corregir código y diagnosticar fallos. */
export const THINKING_DOMAINS = ['automatizacion', 'pipelines'];

/** Razonamiento en este paso: no al forzar la respuesta final (ahí solo se redacta). */
export function thinkingFor(domains: readonly string[], overBudget: boolean): boolean {
  return !overBudget && domains.some((d) => THINKING_DOMAINS.includes(d));
}

async function agentNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  if (ctx.isCancelled()) return { cancelled: true };
  const step = state.step + 1;
  if (step > stepsFor(state.domains) + 1) return { step, final: { answer: QA_AGENT_PROMPTS.FALLBACK, sources: [] } };

  const overBudget =
    step > stepsFor(state.domains) ||
    Date.now() - ctx.startedAt > budgetFor(state.domains).ms ||
    state.toolOutputChars > budgetFor(state.domains).chars;
  const added: BaseMessage[] = overBudget
    ? [new HumanMessage(QA_AGENT_PROMPTS.FORCE_ANSWER)]
    : needsWriteNudge(state, step)
      ? [new HumanMessage(QA_AGENT_PROMPTS.AUTOMATION_WRITE_NOW)]
      : [];
  emit({
    type: 'progress',
    message: step === 1 ? 'Pensando…' : overBudget ? 'Redactando la respuesta…' : `Paso ${step}: razonando…`,
  });
  emit({ type: 'draft', text: '' });

  const tools = toolsFor(ctx, state.domains);
  const modelReply = await ctx.model.invoke(
    [systemFor(ctx, state.domains), ...compact([...state.messages, ...added], state.domains)],
    {
      tools,
      forceTool: overBudget ? 'answer' : forcedStatusTool(state, ctx.question, tools),
      thinking: thinkingFor(state.domains, overBudget),
      onText: (draft: string) => emit({ type: 'draft', text: draft }),
      signal: ctx.signal,
    },
  );
  if (ctx.isCancelled()) return { cancelled: true };
  // validate/commit sin archivos (o con from_draft) usan el borrador guardado: se resuelve antes de aprobar.
  const reply = withDraftCalls(modelReply, state.automationDraft);
  // Escrituras del paso (con argumentos válidos): el grafo se detendrá a pedir aprobación.
  const pendingActions = await pendingActionsFor(ctx.registry, rawCalls(reply), state.domains, ctx.toolCtx);
  return {
    step,
    overBudget,
    messages: added,
    reply,
    pendingActions,
    decisions: [],
    stats: addUsage(state.stats, reply),
  };
}

function textNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Update {
  const answer = replyText(state.reply!).trim();
  // Igual que con answer: un estado de build/release sin consultarlo en el turno se devuelve una vez.
  if (answer && !state.overBudget && needsFreshStatus(runContext(config).question, answer, state.messages)) {
    return {
      reply: null,
      messages: [new AIMessage(answer), new HumanMessage(QA_AGENT_PROMPTS.FRESH_STATUS)],
    };
  }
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
  const reasoning = reply.additional_kwargs?.['reasoning_content'] as string | undefined;
  const messages: BaseMessage[] = [
    new AIMessage({
      content: replyText(reply),
      // Con razonamiento, DeepSeek exige recibir de vuelta su reasoning_content en el ciclo de herramientas.
      additional_kwargs: { [PROVIDER_TOOL_CALLS]: calls, ...(reasoning ? { reasoning_content: reasoning } : {}) },
      tool_calls: reply.tool_calls ?? [],
      invalid_tool_calls: reply.invalid_tool_calls ?? [],
    }),
  ];
  const next: Update = {
    reply: null,
    actions: state.actions,
    plan: state.plan,
    facts: state.facts,
    automationDraft: state.automationDraft,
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
    if (outcome.final) return { ...next, ...cleared, messages, sources: Array.from(sources), final: outcome.final };
    const clipped = clip(outcome.result, budgetFor(state.domains).resultChars);
    toolOutputChars += clipped.length;
    messages.push(new ToolMessage({ content: clipped, tool_call_id: call.id }));
  }
  return { ...next, ...cleared, messages, toolOutputChars, sources: Array.from(sources) };
}

const cleared: Update = { pendingActions: [], decisions: [] };

/**
 * Aprobación: el grafo se detiene antes de este nodo y, al reanudar, las decisiones ya están en
 * el estado. No hace nada más: `tools` decide qué se ejecuta según esas decisiones.
 */
function approvalNode(): Update {
  return {};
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
          ...compact(state.messages, state.domains),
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
    openCode: gateway.openCode,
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
