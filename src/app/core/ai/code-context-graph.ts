/**
 * Agente del contexto técnico (generador de planes) como grafo de LangGraph.js.
 *
 *   START → agent ─┬─ tools ─┬─ agent
 *                  │         └─ END   (finish con contexto)
 *                  ├─ text ──┬─ agent (faltan reglas: se pide una vez)
 *                  │         └─ END   (texto = contexto)
 *                  └─ END (cancelado)
 *
 * Mismas instrucciones, herramientas y límites que el ciclo anterior. El estado es explícito y las
 * dependencias de cada ejecución (modelo, herramientas, avisos, eventos y cancelación) viajan en
 * `configurable.run`. Se carga aparte para no agrandar la pantalla del generador.
 */
import { Annotation, END, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import type { CodeAgentEvent } from '@domain/models/code-agent.model';
import { CODE_AGENT_PROMPTS, CODE_AGENT_TOOLS } from '../config/code-agent-prompts.config';
import { fromChatMessage, GatewayChatModel, PROVIDER_TOOL_CALLS } from './gateway-chat-model';
import {
  addUsage,
  type AgentStats,
  createAgentGraph,
  emptyStats,
  rawCalls,
  recursionLimitFor,
  replyText,
} from './agent-kit/create-agent-graph';
import { parseArgs } from './code-agent-files.utils';
import { CODE_AGENT_BUDGET, type ChatMessage, type CodeAgentGateway, type ToolArgs } from './code-agent-types';

/** Dependencias de la ejecución (viajan en `configurable.run`, no son estado). */
export interface CodeContextRun {
  /** Llamada al proveedor: el modelo de LangChain se arma aquí, no en el runner. */
  llm: CodeAgentGateway['llm'];
  startedAt: number;
  /** Conjunto vivo: las herramientas agregan aquí lo que leen. */
  filesReviewed: Set<string>;
  /** Archivos que ya venían en el prompt: no gastan el cupo de lectura. */
  preloadedCount: number;
  runTool: (name: string, args: ToolArgs) => Promise<string>;
  /** Control a mitad de la exploración: qué revisar antes de cerrar; null si no aplica. */
  progressCheck: () => string | null;
  /** Avisos que se dan una sola vez por corrida; null si no falta nada. */
  frontReminder: () => string | null;
  rulesReminder: (context: string) => string | null;
  emit: (event: CodeAgentEvent) => void;
  isCancelled: () => boolean;
}

interface RunContext extends CodeContextRun {
  model: GatewayChatModel;
  signal: AbortSignal;
}

const replace = <T>(fallback: () => T) => Annotation<T>({ reducer: (_prev: T, next: T) => next, default: fallback });

export const CodeContextState = Annotation.Root({
  /** Conversación que se envía al modelo (se acumula). */
  messages: Annotation<BaseMessage[]>({
    reducer: (prev: BaseMessage[], next: BaseMessage[]) => prev.concat(next),
    default: () => [],
  }),
  step: replace<number>(() => 0),
  toolOutputChars: replace<number>(() => 0),
  overBudget: replace<boolean>(() => false),
  /** Última respuesta del modelo, pendiente de procesar. */
  reply: replace<AIMessage | null>(() => null),
  stats: replace<AgentStats>(() => emptyStats()),
  /** Contexto técnico con el que termina el agente. */
  final: replace<string | null>(() => null),
  cancelled: replace<boolean>(() => false),
});

type CodeContextGraphState = typeof CodeContextState.State;
type Update = Partial<CodeContextGraphState>;

function runContext(config: LangGraphRunnableConfig): RunContext {
  return config.configurable?.['run'] as RunContext;
}

// ─── Nodos ────────────────────────────────────────────────────────────────────

/** Un paso: decide el presupuesto y llama al modelo. */
async function agentNode(state: CodeContextGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const run = runContext(config);
  if (run.isCancelled()) return { cancelled: true };

  const step = state.step + 1;
  if (step > CODE_AGENT_BUDGET.maxSteps + 1) {
    throw new Error('El agente no logró completar la exploración dentro del presupuesto.');
  }
  const overBudget =
    step > CODE_AGENT_BUDGET.maxSteps ||
    Date.now() - run.startedAt > CODE_AGENT_BUDGET.maxDurationMs ||
    state.toolOutputChars > CODE_AGENT_BUDGET.maxToolOutputChars ||
    run.filesReviewed.size - run.preloadedCount >= CODE_AGENT_BUDGET.maxFilesRead;
  const notice = overBudget
    ? CODE_AGENT_PROMPTS.FORCE_FINISH
    : CODE_AGENT_BUDGET.checkSteps.includes(step)
      ? run.progressCheck()
      : null;
  const added: BaseMessage[] = notice ? [new HumanMessage(notice)] : [];

  run.emit({ type: 'progress', message: overBudget ? 'Sintetizando contexto técnico…' : `Paso ${step}: analizando…` });
  const reply = await run.model.invoke([...state.messages, ...added], {
    tools: CODE_AGENT_TOOLS,
    forceTool: overBudget ? 'finish' : undefined,
    signal: run.signal,
  });
  return { step, overBudget, messages: added, reply, stats: addUsage(state.stats, reply) };
}

/** Ejecuta a la vez las herramientas pedidas (solo leen) y responde en su orden; finish con contexto cierra. */
async function toolsNode(state: CodeContextGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const run = runContext(config);
  const reply = state.reply!;
  const calls = rawCalls(reply);
  const reasoning = reply.additional_kwargs?.['reasoning_content'] as string | undefined;
  const messages: BaseMessage[] = [
    new AIMessage({
      content: replyText(reply),
      additional_kwargs: { [PROVIDER_TOOL_CALLS]: calls, ...(reasoning ? { reasoning_content: reasoning } : {}) },
      tool_calls: reply.tool_calls ?? [],
      invalid_tool_calls: reply.invalid_tool_calls ?? [],
    }),
  ];
  let toolOutputChars = state.toolOutputChars;
  const requested = calls.map((call) => ({ call, args: parseArgs(call.function.arguments) }));
  const results = await Promise.all(
    requested.map(({ call, args }) =>
      state.overBudget ? 'Presupuesto agotado. Llama a finish ahora.' : run.runTool(call.function.name, args),
    ),
  );

  for (const [index, { call, args }] of requested.entries()) {
    if (call.function.name === 'finish') {
      const context = String(args.technical_context || '').trim();
      const reminder = context && !state.overBudget ? finishReminder(run, context) : null;
      if (reminder) {
        messages.push(new ToolMessage({ content: reminder, tool_call_id: call.id }));
        continue;
      }
      if (context) return { reply: null, messages, toolOutputChars, final: context };
    }

    const result = clip(results[index]);
    toolOutputChars += result.length;
    messages.push(new ToolMessage({ content: result, tool_call_id: call.id }));
  }

  return { reply: null, messages, toolOutputChars };
}

/** Lo que falta antes de cerrar con finish (cada aviso, una sola vez); null si ya puede terminar. */
function finishReminder(run: RunContext, context: string): string | null {
  const front = run.frontReminder();
  if (front) {
    run.emit({ type: 'tool', message: '🖥️ Revisando la pantalla de la HU antes de terminar…' });
    return front;
  }
  const rules = run.rulesReminder(context);
  if (rules) {
    run.emit({
      type: 'tool',
      message: '🔁 El contexto no trae reglas del código: se pide revisar los diffs antes de terminar…',
    });
  }
  return rules;
}

function clip(result: string): string {
  return result.length > CODE_AGENT_BUDGET.maxToolResultChars
    ? `${result.slice(0, CODE_AGENT_BUDGET.maxToolResultChars)}\n…[resultado truncado]`
    : result;
}

/** El modelo respondió en texto (sin herramientas): ese texto es el contexto. */
function textNode(state: CodeContextGraphState, config: LangGraphRunnableConfig): Update {
  const run = runContext(config);
  const text = replyText(state.reply!).trim();
  if (!text) throw new Error('El agente no devolvió contexto técnico. Intenta de nuevo.');
  const rules = state.overBudget ? null : run.rulesReminder(text);
  if (rules) return { reply: null, messages: [new AIMessage(text), new HumanMessage(rules)] };
  return { reply: null, final: text };
}

// ─── Grafo ────────────────────────────────────────────────────────────────────

function routeAfterAgent(state: CodeContextGraphState): 'tools' | 'text' | typeof END {
  if (state.cancelled || !state.reply) return END;
  return rawCalls(state.reply).length ? 'tools' : 'text';
}

function routeToAgentOrEnd(state: CodeContextGraphState): 'agent' | typeof END {
  return state.final !== null || state.cancelled ? END : 'agent';
}

export const codeContextGraph = createAgentGraph({
  name: 'code-context-agent',
  state: CodeContextState,
  nodes: { agent: agentNode, tools: toolsNode, text: textNode },
  routeAfterAgent,
  routeToAgentOrEnd,
});

/** Explora el código con el grafo y devuelve el contexto técnico del agente; null si se cancela. */
export async function runCodeContextGraph(
  messages: ChatMessage[],
  run: CodeContextRun,
): Promise<{ context: string; stats: AgentStats } | null> {
  const abort = new AbortController();
  const watch = setInterval(() => run.isCancelled() && abort.abort(), 200);
  const ctx: RunContext = {
    ...run,
    model: new GatewayChatModel((sent, options) =>
      run.llm(sent, { tools: options.tools, forceFinish: !!options.forceTool }),
    ),
    signal: abort.signal,
  };

  try {
    const last = (await codeContextGraph.invoke(
      { messages: messages.map(fromChatMessage) },
      {
        configurable: { run: ctx },
        recursionLimit: recursionLimitFor(CODE_AGENT_BUDGET.maxSteps),
        signal: abort.signal,
      },
    )) as CodeContextGraphState;
    if (last.cancelled || last.final === null || run.isCancelled()) return null;
    return { context: last.final, stats: last.stats };
  } catch (error) {
    if (run.isCancelled()) return null;
    throw error;
  } finally {
    clearInterval(watch);
  }
}
