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
import { END } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import {
  HU_AGENT_BUDGET,
  HU_AGENT_CODE_TOOLS,
  HU_AGENT_OWN_TOOLS,
  HU_AGENT_PROMPTS,
} from '../config/hu-agent-prompts.config';
import { GatewayChatModel, fromChatMessage } from './gateway-chat-model';
import {
  createAgentGraph,
  isTruncated,
  partialAnswer,
  rawCalls,
  recursionLimitFor,
} from './agent-kit/create-agent-graph';
import { scenariosSignature } from './hu-scenario-ops';
import type {
  HuAgentAnswer,
  HuAgentEvent,
  HuAgentGateway,
  HuAgentHu,
  HuAgentMemory,
  HuAgentStats,
  HuScenarioProposal,
} from './hu-agent-runner';
import { annotateNotes, clip, normalizeNote, recentHistory } from './hu-agent-runner';
import { agentNode, continueAnswerNode, textNode } from './hu-agent-nodes';
import { FALLBACK_ANSWER, type HuAgentGraphState, type HuAgentRunContext, HuAgentState } from './hu-agent-state';
import { toolsNode } from './hu-agent-tools-node';

export { type HuAgentRunContext, HuAgentState, type HuAgentGraphState } from './hu-agent-state';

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

/** Grafo del agente de la HU, armado con el kit común (mismos nodos y rutas que antes). */
export const huAgentGraph = createAgentGraph({
  name: 'hu-agent',
  state: HuAgentState,
  nodes: { agent: agentNode, tools: toolsNode, text: textNode, continueAnswer: continueAnswerNode },
  routeAfterAgent,
  routeToAgentOrEnd,
});

/** Pasos del grafo como máximo: cada paso del agente son dos nodos, más los pasos extra y la continuación. */
const RECURSION_LIMIT = recursionLimitFor(HU_AGENT_BUDGET.maxSteps, HU_AGENT_BUDGET.editGraceSteps);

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
