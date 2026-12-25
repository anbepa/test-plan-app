import {
  END,
  START,
  StateGraph,
  type AnnotationRoot,
  type BaseCheckpointSaver,
  type CompiledStateGraph,
  type LangGraphRunnableConfig,
  type StateDefinition,
  type StateType,
  type UpdateType,
} from '@langchain/langgraph';
import type { AIMessage } from '@langchain/core/messages';
import { partialJsonString } from '../chat-stream';
import type { ToolCall } from '../code-agent-runner';
import { PROVIDER_TOOL_CALLS } from '../gateway-chat-model';

/**
 * Base reutilizable de los agentes sobre LangGraph.js: nodos y rutas genéricos más utilidades
 * comunes (uso de tokens, llamadas del proveedor, respuestas cortadas, concurrencia).
 *
 *   START → [route →] agent ─┬─ tools ──────────── agent | END
 *                            ├─ approval → tools | agent      (si hay nodo approval)
 *                            ├─ text ───────────── agent | END
 *                            ├─ continue_answer → END         (si hay nodo continueAnswer)
 *                            └─ END
 */

/** Uso de una respuesta: llamadas, lecturas, tokens y tiempo. */
export interface AgentStats {
  llmCalls: number;
  toolCalls: number;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** DeepSeek razonó antes de responder. */
  deep?: boolean;
  /** Nivel de esfuerzo con el que respondió Copilot. */
  effort?: string;
  cachedTokens?: number;
  /** El modelo que eligió Copilot en «Automático». */
  autoModel?: string;
}

export type AgentNodeName = 'route' | 'agent' | 'tools' | 'text' | 'continue_answer' | 'approval';
export type AfterAgent = 'tools' | 'approval' | 'text' | 'continue_answer' | typeof END;
export type ToAgentOrEnd = 'agent' | typeof END;

type NodeFn<S> = (state: S, config: LangGraphRunnableConfig) => unknown;

export interface AgentGraphSpec<SD extends StateDefinition, S> {
  name: string;
  state: AnnotationRoot<SD>;
  nodes: {
    agent: NodeFn<S>;
    tools: NodeFn<S>;
    text: NodeFn<S>;
    /** Pide seguir una respuesta cortada (opcional). */
    continueAnswer?: NodeFn<S>;
    /** Elige los dominios antes del primer paso (opcional). */
    route?: NodeFn<S>;
    /** Pausa para aprobar acciones de escritura (opcional; necesita checkpointer). */
    approval?: NodeFn<S>;
  };
  routeAfterAgent: (state: S) => AfterAgent;
  /** Tras tools y text: seguir razonando o terminar. */
  routeToAgentOrEnd: (state: S) => ToAgentOrEnd;
  /** Tras approval (si existe): ejecutar lo aprobado o volver al agente. */
  routeAfterApproval?: (state: S) => 'tools' | 'agent';
  checkpointer?: BaseCheckpointSaver;
  /**
   * Nodos antes de los que el grafo se detiene (pausa estática). Se usa para las aprobaciones:
   * funciona en el navegador, a diferencia de `interrupt()`, que necesita AsyncLocalStorage.
   */
  interruptBefore?: AgentNodeName[];
}

/** Interfaz mínima del constructor: las rutas se arman en tiempo de ejecución según los nodos presentes. */
interface Builder {
  addNode(name: string, fn: unknown): Builder;
  addEdge(from: string, to: string): Builder;
  addConditionalEdges(from: string, fn: unknown, ends: string[]): Builder;
  compile(options: { name: string; checkpointer?: BaseCheckpointSaver; interruptBefore?: string[] }): unknown;
}

export type AgentGraph<SD extends StateDefinition> = CompiledStateGraph<StateType<SD>, UpdateType<SD>, string>;

/** Arma y compila el grafo con los nodos comunes. */
export function createAgentGraph<SD extends StateDefinition>(spec: AgentGraphSpec<SD, StateType<SD>>): AgentGraph<SD> {
  const { nodes } = spec;
  const hasApproval = !!nodes.approval;
  const afterAgent: string[] = [
    'tools',
    'text',
    ...(nodes.continueAnswer ? ['continue_answer'] : []),
    END,
    ...(hasApproval ? ['approval'] : []),
  ];
  let graph = (new StateGraph(spec.state) as unknown as Builder)
    .addNode('agent', nodes.agent)
    .addNode('tools', nodes.tools)
    .addNode('text', nodes.text);
  if (nodes.continueAnswer) {
    graph = graph.addNode('continue_answer', nodes.continueAnswer).addEdge('continue_answer', END);
  }
  if (nodes.route) graph = graph.addNode('route', nodes.route).addEdge(START, 'route').addEdge('route', 'agent');
  else graph = graph.addEdge(START, 'agent');
  if (nodes.approval) {
    graph = graph
      .addNode('approval', nodes.approval)
      .addConditionalEdges('approval', spec.routeAfterApproval ?? (() => 'tools'), ['tools', 'agent']);
  }
  return graph
    .addConditionalEdges('agent', spec.routeAfterAgent, afterAgent)
    .addConditionalEdges('tools', spec.routeToAgentOrEnd, ['agent', END])
    .addConditionalEdges('text', spec.routeToAgentOrEnd, ['agent', END])
    .compile({
      name: spec.name,
      ...(spec.checkpointer ? { checkpointer: spec.checkpointer } : {}),
      ...(spec.interruptBefore?.length ? { interruptBefore: spec.interruptBefore } : {}),
    }) as AgentGraph<SD>;
}

/** Pasos del grafo como máximo: cada paso del agente son dos nodos, más los extra. */
export function recursionLimitFor(maxSteps: number, extraSteps = 0): number {
  return 2 * (maxSteps + 1 + extraSteps) + 4;
}

// ─── Utilidades de las respuestas del modelo ─────────────────────────────────

export function emptyStats(): AgentStats {
  return { llmCalls: 0, toolCalls: 0, promptTokens: 0, completionTokens: 0, durationMs: 0, cachedTokens: 0 };
}

export function addUsage<T extends AgentStats>(stats: T, reply: AIMessage): T {
  const usage = reply.usage_metadata;
  return {
    ...stats,
    llmCalls: stats.llmCalls + 1,
    promptTokens: stats.promptTokens + (usage?.input_tokens || 0),
    completionTokens: stats.completionTokens + (usage?.output_tokens || 0),
    cachedTokens: (stats.cachedTokens || 0) + (usage?.input_token_details?.cache_read || 0),
    // Lo que de verdad hizo el modelo, no lo que se le pidió.
    ...(reply.response_metadata?.['reasoned'] ? { deep: true } : {}),
    ...(reply.response_metadata?.['effort'] ? { effort: reply.response_metadata['effort'] } : {}),
    ...(reply.response_metadata?.['auto_model'] ? { autoModel: reply.response_metadata['auto_model'] } : {}),
  };
}

/** Llamadas a herramientas tal como las devolvió el proveedor. */
export function rawCalls(reply: AIMessage): ToolCall[] {
  return ((reply.additional_kwargs?.[PROVIDER_TOOL_CALLS] as ToolCall[] | undefined) || []).filter(
    (call) => call?.function?.name,
  );
}

export function replyText(reply: AIMessage): string {
  return typeof reply.content === 'string' ? reply.content : '';
}

export function isTruncated(reply: AIMessage): boolean {
  return reply.response_metadata?.['finish_reason'] === 'length';
}

/** Texto parcial de una respuesta cortada (en la herramienta answer o como texto). */
export function partialAnswer(reply: AIMessage): string {
  const answerCall = rawCalls(reply).find((call) => call.function.name === 'answer');
  return (answerCall ? partialJsonString(answerCall.function.arguments || '', 'answer') : replyText(reply)).trim();
}

/** ¿Hay que pedir que siga? Un texto suelto cortado siempre; una respuesta final, si ya va avanzada. */
export function needsContinuation(reply: AIMessage, minChars: number): boolean {
  if (!isTruncated(reply)) return false;
  const partial = partialAnswer(reply);
  return partial.length >= minChars || (!!partial && !rawCalls(reply).length);
}

/** Se agrega a una respuesta que no se pudo completar, para que no parezca terminada. */
export const CUT_NOTICE = '\n\n_⚠ La respuesta quedó cortada. Escribe «continúa» para ver el resto._';

/** Argumentos JSON del modelo; si no se pueden leer, objeto vacío. */
export function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** El modelo mandó argumentos que no son JSON (p. ej. cortados): leerlos como `{}` consultaría otra cosa. */
export function hasBrokenArgs(raw: string): boolean {
  try {
    JSON.parse(raw || '{}');
    return false;
  } catch {
    return true;
  }
}

export function errorText(error: unknown): string {
  const e = error as { error?: { message?: string }; message?: string } | null;
  return e?.error?.message || e?.message || 'error';
}

/** Semáforo simple: como máximo `limit` tareas a la vez. */
export function createLimiter(limit: number): { acquire: () => Promise<void>; release: () => void } {
  let running = 0;
  const queue: (() => void)[] = [];
  return {
    acquire: () =>
      new Promise<void>((resolve) => {
        if (running < limit) {
          running++;
          resolve();
        } else
          queue.push(() => {
            running++;
            resolve();
          });
      }),
    release: () => {
      running--;
      queue.shift()?.();
    },
  };
}
