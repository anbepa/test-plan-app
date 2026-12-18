import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import {
  HU_AGENT_BUDGET,
  HU_AGENT_CODE_TOOLS,
  HU_AGENT_CODE_TOOL_NAMES,
  HU_AGENT_OWN_TOOLS,
  HU_AGENT_PROMPTS,
} from '../config/hu-agent-prompts.config';
import { partialJsonString } from './chat-stream';
import type { ToolCall } from './code-agent-runner';
import { GatewayChatModel, PROVIDER_TOOL_CALLS, fromChatMessage, toChatMessage } from './gateway-chat-model';
import { ScenarioChange, applyScenarioOps, describeScenarios, scenariosSignature } from './hu-scenario-ops';
import type {
  HuAgentAnswer,
  HuAgentEvent,
  HuAgentGateway,
  HuAgentHu,
  HuAgentMemory,
  HuAgentStats,
  HuCodeAccess,
  HuScenarioProposal,
} from './hu-agent-runner';
import {
  annotateNotes,
  asksMatrixEdit,
  clip,
  normalizeNote,
  claimsMissingProposal,
  compactToolResults,
  joinContinuation,
  looksLikeIntent,
  recentHistory,
} from './hu-agent-runner';
import type { DetailedTestCase } from '@shared/models/hu-data.model';

/**
 * Agente de la HU como grafo de LangGraph.js.
 *
 *   START → agent ─┬─ tools ──┬─ agent (siguiente paso)
 *                  │          └─ END   (llamó a answer)
 *                  ├─ text ───┬─ agent (aviso de intención / propuesta no registrada)
 *                  │          └─ END   (texto = respuesta)
 *                  ├─ continue_answer → END (la respuesta se cortó: pide que siga)
 *                  └─ END (cancelado o presupuesto agotado)
 *
 * El estado es explícito y tipado; las dependencias de cada ejecución (modelo, acceso al código,
 * eventos y cancelación) viajan en `configurable.run`. Los eventos para la interfaz salen por el
 * stream "custom" de LangGraph.
 */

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
type Update = Partial<HuAgentGraphState>;

const FALLBACK_ANSWER =
  'No logré completar la respuesta dentro del presupuesto. Intenta con una pregunta más concreta (pantalla, campo o criterio).';

/** Herramientas de código que se ejecutan a la vez cuando el modelo pide varias en el mismo paso. */
const CODE_TOOL_CONCURRENCY = 3;

function runContext(config: LangGraphRunnableConfig): HuAgentRunContext {
  return config.configurable?.['run'] as HuAgentRunContext;
}

function emitter(config: LangGraphRunnableConfig) {
  const ctx = runContext(config);
  return (event: HuAgentEvent) => {
    if (!ctx.isCancelled()) config.writer?.(event);
  };
}

function emptyStats(): HuAgentStats {
  return { llmCalls: 0, toolCalls: 0, promptTokens: 0, completionTokens: 0, durationMs: 0, cachedTokens: 0 };
}

function addUsage(stats: HuAgentStats, reply: AIMessage): HuAgentStats {
  const usage = reply.usage_metadata;
  return {
    ...stats,
    llmCalls: stats.llmCalls + 1,
    promptTokens: stats.promptTokens + (usage?.input_tokens || 0),
    completionTokens: stats.completionTokens + (usage?.output_tokens || 0),
    cachedTokens: (stats.cachedTokens || 0) + (usage?.input_token_details?.cache_read || 0),
  };
}

function rawCalls(reply: AIMessage): ToolCall[] {
  return ((reply.additional_kwargs?.[PROVIDER_TOOL_CALLS] as ToolCall[] | undefined) || []).filter(
    (call) => call?.function?.name,
  );
}

function text(reply: AIMessage): string {
  return typeof reply.content === 'string' ? reply.content : '';
}

function isTruncated(reply: AIMessage): boolean {
  return reply.response_metadata?.['finish_reason'] === 'length';
}

/** Texto parcial de una respuesta cortada (en la herramienta answer o como texto). */
function partialAnswer(reply: AIMessage): string {
  const answerCall = rawCalls(reply).find((call) => call.function.name === 'answer');
  return (answerCall ? partialJsonString(answerCall.function.arguments || '', 'answer') : text(reply)).trim();
}

/** Lo que el modelo ve en cada paso: solo los últimos resultados de herramientas viajan completos. */
function compact(messages: BaseMessage[]): BaseMessage[] {
  return compactToolResults(messages.map(toChatMessage)).map(fromChatMessage);
}

function needsEditNudge(state: HuAgentGraphState, ctx: HuAgentRunContext, answer: string): boolean {
  return !state.editNudged && !state.proposedChanges.length && claimsMissingProposal(answer, ctx.pendingBefore);
}

function wantsEdit(state: HuAgentGraphState, ctx: HuAgentRunContext): boolean {
  return (
    !state.proposedChanges.length && (state.plan.join(' ').includes('edit_scenarios') || asksMatrixEdit(ctx.question))
  );
}

// ─── Nodos ────────────────────────────────────────────────────────────────────

/** Un paso de razonamiento: decide el presupuesto y llama al modelo. */
async function agentNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  if (ctx.isCancelled()) return { cancelled: true };

  const step = state.step + 1;
  const limit = HU_AGENT_BUDGET.maxSteps + 1 + (state.graceLeft >= 0 ? HU_AGENT_BUDGET.editGraceSteps : 0);
  if (step > limit) return { step, final: { answer: FALLBACK_ANSWER, sources: [] } };

  let overBudget =
    step > HU_AGENT_BUDGET.maxSteps ||
    Date.now() - ctx.startedAt > HU_AGENT_BUDGET.maxDurationMs ||
    state.toolOutputChars > HU_AGENT_BUDGET.maxToolOutputChars;
  let graceLeft = state.graceLeft;
  const added: BaseMessage[] = [];
  // Si se agota el presupuesto antes de emitir una edición pedida, hay unos pasos extra (sin código).
  if (overBudget && graceLeft === -1 && wantsEdit(state, ctx)) {
    graceLeft = HU_AGENT_BUDGET.editGraceSteps;
    added.push(new HumanMessage(HU_AGENT_PROMPTS.EDIT_GRACE));
  }
  const inGrace = overBudget && graceLeft > 0 && !state.proposedChanges.length;
  if (inGrace) {
    graceLeft--;
    overBudget = false;
  }
  if (overBudget) added.push(new HumanMessage(HU_AGENT_PROMPTS.FORCE_ANSWER));

  emit({
    type: 'progress',
    message:
      step === 1
        ? ctx.deep
          ? 'Planificando…'
          : 'Pensando…'
        : overBudget
          ? 'Redactando la respuesta…'
          : `Paso ${step}: razonando…`,
  });
  emit({ type: 'draft', text: '' });

  // Solo se fuerza "answer" al final: forzar "plan" al inicio hacía que DeepSeek creyera que no podía editar.
  const reply = await ctx.model.invoke(compact([...state.messages, ...added]), {
    tools: ctx.tools,
    forceTool: overBudget ? 'answer' : undefined,
    onText: (draft: string) => emit({ type: 'draft', text: draft }),
    signal: ctx.signal,
  });
  if (ctx.isCancelled()) return { cancelled: true };

  return {
    step,
    graceLeft,
    overBudget,
    inGrace,
    messages: added,
    reply,
    stats: addUsage(state.stats, reply),
  };
}

/** El modelo respondió con texto (sin herramientas). */
function textNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Update {
  const ctx = runContext(config);
  const answer = text(state.reply!).trim();
  if (answer && !state.overBudget && needsEditNudge(state, ctx, answer)) {
    return {
      editNudged: true,
      reply: null,
      messages: [new AIMessage(answer), new HumanMessage(HU_AGENT_PROMPTS.EDIT_NUDGE)],
    };
  }
  // Un texto corto suele ser un aviso de intención ("La reviso."): se le pide una vez que siga.
  if (answer && (state.overBudget || state.textNudged || !looksLikeIntent(answer))) {
    return { reply: null, final: { answer, sources: [] } };
  }
  if (answer) {
    return {
      textNudged: true,
      reply: null,
      messages: [new AIMessage(answer), new HumanMessage(HU_AGENT_PROMPTS.CONTINUE)],
    };
  }
  return { reply: null, messages: [new HumanMessage(HU_AGENT_PROMPTS.FORCE_ANSWER)] };
}

/** Ejecuta las herramientas pedidas. Las de código (lecturas) corren en paralelo. */
async function toolsNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  const reply = state.reply!;
  const calls = rawCalls(reply);
  const reasoning = reply.additional_kwargs?.['reasoning_content'] as string | undefined;
  const messages: BaseMessage[] = [
    new AIMessage({
      content: text(reply),
      additional_kwargs: { [PROVIDER_TOOL_CALLS]: calls, ...(reasoning ? { reasoning_content: reasoning } : {}) },
      tool_calls: reply.tool_calls ?? [],
      invalid_tool_calls: reply.invalid_tool_calls ?? [],
    }),
  ];

  let { plan, newNotes, workingCases, proposedChanges, editNudged, toolOutputChars } = state;
  const known = new Set<string>(state.knownNotes);
  const sources = new Set<string>(state.sources);
  const stats = { ...state.stats };

  // Lecturas de código del paso: se lanzan juntas (hasta la primera llamada a answer, que cierra el paso).
  const firstAnswer = calls.findIndex((call) => call.function.name === 'answer');
  const codeCalls = calls
    .slice(0, firstAnswer === -1 ? calls.length : firstAnswer)
    .filter((call) => HU_AGENT_CODE_TOOL_NAMES.has(call.function.name));
  const codeResults = runCodeTools(codeCalls, state, ctx, emit, stats, sources);

  for (const call of calls) {
    const args = parseArgs(call.function.arguments);
    const name = call.function.name;
    let result = '';

    if (name === 'answer') {
      const answer = String(args.answer || '').trim();
      if (
        answer &&
        !state.overBudget &&
        !editNudged &&
        !proposedChanges.length &&
        claimsMissingProposal(answer, ctx.pendingBefore)
      ) {
        editNudged = true;
        result = HU_AGENT_PROMPTS.EDIT_NUDGE;
      } else if (answer) {
        await Promise.allSettled(codeResults.values());
        (Array.isArray(args.sources) ? args.sources : []).forEach((s: unknown) => s && sources.add(String(s)));
        return {
          reply: null,
          plan,
          newNotes,
          workingCases,
          proposedChanges,
          editNudged,
          stats,
          sources: Array.from(sources),
          knownNotes: Array.from(known),
          final: { answer, sources: [] },
        };
      } else {
        result = 'La respuesta llegó vacía: vuelve a llamar a answer con el texto.';
      }
    } else if (name === 'plan') {
      plan = (Array.isArray(args.steps) ? args.steps : [])
        .map((s: unknown) => String(s).trim())
        .filter(Boolean)
        .slice(0, 4);
      const needsCode = !!args.needs_code;
      emit({ type: 'plan', steps: plan, needsCode });
      result = HU_AGENT_PROMPTS.PLAN_RESULT(needsCode, ctx.hasCode);
    } else if (name === 'remember') {
      const fact = String(args.fact || '')
        .trim()
        .slice(0, 400);
      if (fact && !known.has(normalizeNote(fact))) {
        known.add(normalizeNote(fact));
        newNotes = [...newNotes, `[${new Date().toISOString().slice(0, 10)}] ${fact}`];
        emit({ type: 'note', note: fact });
      }
      result = 'Guardado en la memoria de la HU.';
    } else if (name === 'read_scenarios') {
      emit({ type: 'tool', message: 'Leyendo la matriz de escenarios' });
      result =
        describeScenarios(workingCases, Array.isArray(args.cases) ? args.cases : undefined) +
        (proposedChanges.length
          ? '\n\n(Incluye los cambios que propusiste en esta respuesta; la numeración ya es la nueva.)'
          : '');
    } else if (name === 'edit_scenarios') {
      const edit = applyScenarioOps(workingCases, Array.isArray(args.operations) ? args.operations : []);
      if (edit.errors.length) {
        result = `No se aplicó ninguna operación:\n- ${edit.errors.join('\n- ')}\nCorrige y vuelve a llamar a edit_scenarios (lee la matriz con read_scenarios si dudas de la numeración).`;
      } else {
        workingCases = edit.cases;
        proposedChanges = [...proposedChanges, ...edit.changes];
        emit({ type: 'proposal', changes: [...proposedChanges] });
        result =
          `Propuesta registrada: ${edit.changes.length} cambio(s). Con ella la matriz queda en ${workingCases.length} escenario(s); ` +
          'si haces otra edición, usa la numeración nueva. El QA debe aplicarla con el botón: en answer resume lo propuesto y pídele que lo revise.';
      }
    } else if (HU_AGENT_CODE_TOOL_NAMES.has(name)) {
      // Las lecturas de antes de answer ya están en curso; una posterior (answer rechazado) se lanza ahora.
      result = await (codeResults.get(call) ?? runCodeTools([call], state, ctx, emit, stats, sources).get(call)!);
    } else {
      result = `Herramienta desconocida: ${name}.`;
    }

    const clipped = clip(result, HU_AGENT_BUDGET.maxToolResultChars);
    toolOutputChars += clipped.length;
    messages.push(new ToolMessage({ content: clipped, tool_call_id: call.id }));
  }

  return {
    reply: null,
    messages,
    plan,
    newNotes,
    workingCases,
    proposedChanges,
    editNudged,
    toolOutputChars,
    stats,
    sources: Array.from(sources),
    knownNotes: Array.from(known),
  };
}

/** Respuesta larga que se cortó (tokens o tiempo del servidor): pide seguir donde quedó, hasta 2 veces. */
async function continueAnswerNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  let full = partialAnswer(state.reply!);
  let stats = state.stats;
  for (let round = 0; round < 2 && !ctx.isCancelled(); round++) {
    emit({ type: 'progress', message: 'La respuesta es larga: continuando donde quedó…' });
    const sent = [
      ...compact(state.messages),
      new AIMessage(full),
      new HumanMessage(HU_AGENT_PROMPTS.CONTINUE_CUT(full.slice(-300))),
    ];
    let reply: AIMessage;
    try {
      const base = full;
      reply = await ctx.model.invoke(sent, {
        tools: ctx.tools,
        onText: (draft: string) => emit({ type: 'draft', text: joinContinuation(base, draft) }),
        signal: ctx.signal,
      });
    } catch {
      break;
    }
    stats = addUsage(stats, reply);
    const answerCall = rawCalls(reply).find((call) => call.function.name === 'answer');
    const piece = answerCall ? partialJsonString(answerCall.function.arguments || '', 'answer') : text(reply);
    if (!piece.trim()) break;
    full = joinContinuation(full, piece);
    if (!isTruncated(reply)) break;
  }
  if (ctx.isCancelled()) return { cancelled: true, stats };
  return { reply: null, stats, final: { answer: full.trim(), sources: [] } };
}

// ─── Herramientas de código ───────────────────────────────────────────────────

function codeToolBlocked(state: HuAgentGraphState, ctx: HuAgentRunContext): string | null {
  if (!ctx.openCode) return HU_AGENT_PROMPTS.NO_CODE;
  if (state.inGrace)
    return 'Presupuesto de investigación agotado: no leas más código; emite la propuesta con edit_scenarios.';
  if (state.overBudget) return 'Presupuesto agotado. Llama a answer ahora.';
  return null;
}

/** Lanza las lecturas de código del paso con concurrencia limitada; cada resultado queda por llamada. */
function runCodeTools(
  calls: ToolCall[],
  state: HuAgentGraphState,
  ctx: HuAgentRunContext,
  emit: (event: HuAgentEvent) => void,
  stats: HuAgentStats,
  sources: Set<string>,
): Map<ToolCall, Promise<string>> {
  const results = new Map<ToolCall, Promise<string>>();
  const blocked = codeToolBlocked(state, ctx);
  let running = 0;
  const queue: (() => void)[] = [];
  const slot = () =>
    new Promise<void>((resolve) => {
      if (running < CODE_TOOL_CONCURRENCY) {
        running++;
        resolve();
      } else queue.push(() => (running++, resolve()));
    });
  const release = () => {
    running--;
    queue.shift()?.();
  };

  for (const call of calls) {
    if (blocked) {
      results.set(call, Promise.resolve(blocked));
      continue;
    }
    const name = call.function.name;
    const args = parseArgs(call.function.arguments);
    results.set(
      call,
      (async () => {
        let access: HuCodeAccess;
        try {
          if (!ctx.code) {
            emit({ type: 'progress', message: 'Abriendo el código de la HU…' });
            ctx.code = ctx.openCode!();
          }
          access = await ctx.code;
        } catch (error: unknown) {
          return `No se pudo abrir el código de la HU (${errorText(error)}). Responde con la memoria usando answer y aclara qué no se pudo verificar.`;
        }
        await slot();
        try {
          stats.toolCalls++;
          const result = await access.runTool(name, args);
          collectSources(name, args).forEach((source) => sources.add(source));
          return result;
        } catch (error: unknown) {
          return `No se pudo ejecutar ${name}: ${errorText(error)}.`;
        } finally {
          release();
        }
      })(),
    );
  }
  return results;
}

// ─── Grafo ────────────────────────────────────────────────────────────────────

function routeAfterAgent(state: HuAgentGraphState): 'tools' | 'text' | 'continue_answer' | typeof END {
  if (state.cancelled || state.final || !state.reply) return END;
  if (isTruncated(state.reply) && partialAnswer(state.reply).length >= HU_AGENT_BUDGET.minPlainAnswerChars) {
    return 'continue_answer';
  }
  return rawCalls(state.reply).length ? 'tools' : 'text';
}

function routeToAgentOrEnd(state: HuAgentGraphState): 'agent' | typeof END {
  return state.final || state.cancelled ? END : 'agent';
}

export const huAgentGraph = new StateGraph(HuAgentState)
  .addNode('agent', agentNode)
  .addNode('tools', toolsNode)
  .addNode('text', textNode)
  .addNode('continue_answer', continueAnswerNode)
  .addEdge(START, 'agent')
  .addConditionalEdges('agent', routeAfterAgent, ['tools', 'text', 'continue_answer', END])
  .addConditionalEdges('tools', routeToAgentOrEnd, ['agent', END])
  .addConditionalEdges('text', routeToAgentOrEnd, ['agent', END])
  .addEdge('continue_answer', END)
  .compile({ name: 'hu-agent' });

/** Pasos del grafo como máximo: cada paso del agente son dos nodos, más los pasos extra y la continuación. */
const RECURSION_LIMIT = 2 * (HU_AGENT_BUDGET.maxSteps + 1 + HU_AGENT_BUDGET.editGraceSteps) + 4;

/**
 * Responde una pregunta sobre la HU con el grafo. Devuelve null si se cancela.
 * Misma interfaz que el ciclo anterior (HuAgentRunner) para no tocar el servicio ni la interfaz.
 */
export async function runHuAgentGraph(
  gateway: HuAgentGateway,
  question: string,
  hu: HuAgentHu,
  memory: HuAgentMemory,
  emit: (event: HuAgentEvent) => void,
  isCancelled: () => boolean,
  options: { deep?: boolean },
): Promise<HuAgentAnswer | null> {
  const deep = !!options.deep;
  const hasCode = !!gateway.openCode;
  const annotated = annotateNotes(memory.notes, memory.contextUpdatedAt);
  // Un hecho ⚠ que se vuelve a confirmar se guarda de nuevo (renueva su fecha); uno vigente no se repite.
  const knownNotes = memory.notes.filter((_, i) => !annotated[i].includes('⚠ verificar')).map(normalizeNote);
  const baseCases = hu.cases || [];

  const initial: BaseMessage[] = [
    new SystemMessage(HU_AGENT_PROMPTS.SYSTEM(hasCode, HU_AGENT_BUDGET.maxSteps, deep)),
    new HumanMessage(
      HU_AGENT_PROMPTS.CONTEXT(
        hu,
        clip(memory.technicalContext, HU_AGENT_BUDGET.maxContextChars),
        annotated,
        hasCode ? 'disponible para leer en vivo con las herramientas' : 'no disponible',
      ),
    ),
    new AIMessage('Entendido. Tengo la HU, sus escenarios y la memoria. ¿Cuál es la pregunta?'),
    ...recentHistory(memory.history, HU_AGENT_BUDGET.historyTurns).map(fromChatMessage),
    new HumanMessage(question.trim()),
  ];

  const abort = new AbortController();
  const watch = setInterval(() => isCancelled() && abort.abort(), 200);
  const ctx: HuAgentRunContext = {
    model: new GatewayChatModel(gateway.llm),
    tools: [...HU_AGENT_OWN_TOOLS, ...(hasCode ? HU_AGENT_CODE_TOOLS : [])],
    question,
    deep,
    hasCode,
    startedAt: Date.now(),
    pendingBefore: memory.history.some((turn) => turn.proposal?.status === 'pending'),
    openCode: gateway.openCode,
    isCancelled,
    signal: abort.signal,
  };

  let last: HuAgentGraphState | null = null;
  try {
    const stream = await huAgentGraph.stream(
      { messages: initial, knownNotes, baseCases, workingCases: baseCases },
      {
        configurable: { run: ctx },
        streamMode: ['custom', 'values'],
        recursionLimit: RECURSION_LIMIT,
        signal: abort.signal,
      },
    );
    for await (const [mode, chunk] of stream as AsyncIterable<[string, unknown]>) {
      if (mode === 'custom') {
        if (!isCancelled()) emit(chunk as HuAgentEvent);
      } else last = chunk as HuAgentGraphState;
    }
  } catch (error) {
    if (isCancelled()) return null;
    throw error;
  } finally {
    clearInterval(watch);
  }

  if (!last || last.cancelled || isCancelled()) return null;
  const final = last.final ?? { answer: FALLBACK_ANSWER, sources: [] };
  const sources = new Set<string>(last.sources);
  final.sources.forEach((source) => source && sources.add(source));
  const stats: HuAgentStats = { ...last.stats, durationMs: Date.now() - ctx.startedAt, deep };
  const proposal: HuScenarioProposal | undefined = last.proposedChanges.length
    ? {
        changes: last.proposedChanges,
        cases: last.workingCases,
        baseSignature: scenariosSignature(baseCases),
        status: 'pending',
      }
    : undefined;
  return {
    answer: final.answer.trim(),
    sources: Array.from(sources).slice(0, 20),
    plan: last.plan,
    newNotes: last.newNotes,
    stats,
    ...(proposal ? { proposal } : {}),
  };
}

// ─── Utilidades ───────────────────────────────────────────────────────────────

function collectSources(name: string, args: Record<string, any>): string[] {
  if (name === 'read_files' && Array.isArray(args['files'])) {
    return args['files']
      .map((file: { path?: string; start_line?: number; end_line?: number }) => {
        const lines = file?.start_line ? `:${file.start_line}${file.end_line ? `-${file.end_line}` : ''}` : '';
        return `${args['repo'] ? `${args['repo']}:` : ''}${file?.path || ''}${lines}`;
      })
      .filter((source: string) => source && !/^:/.test(source));
  }
  if (name === 'diff_file' && args['path']) return [`${args['repo'] ? `${args['repo']}:` : ''}${args['path']} (diff)`];
  if (name === 'read_app_file' && args['path']) return [`${args['repo']}:${args['path']}`];
  return [];
}

function errorText(error: unknown): string {
  const e = error as { error?: { message?: string }; message?: string } | null;
  return e?.error?.message || e?.message || 'error';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- argumentos JSON libres del modelo
function parseArgs(raw: string): any {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}
