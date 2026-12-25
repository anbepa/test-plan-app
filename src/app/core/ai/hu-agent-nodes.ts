/** Nodos de modelo y de texto del grafo del agente de la HU. */
import { type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, HumanMessage } from '@langchain/core/messages';
import { HU_AGENT_BUDGET, HU_AGENT_PROMPTS } from '../config/hu-agent-prompts.config';
import { partialJsonString } from './chat-stream';
import {
  CUT_NOTICE,
  addUsage,
  isTruncated,
  partialAnswer,
  rawCalls,
  replyText as text,
} from './agent-kit/create-agent-graph';
import { asksMatrixEdit, claimsMissingProposal, joinContinuation, looksLikeIntent } from './hu-agent-runner';
import {
  emitter,
  FALLBACK_ANSWER,
  type HuAgentGraphState,
  type HuAgentRunContext,
  runContext,
  type Update,
} from './hu-agent-state';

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
export async function agentNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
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
  const reply = await ctx.model.invoke([...state.messages, ...added], {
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
export function textNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Update {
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

/** Respuesta larga que se cortó (tokens o tiempo del servidor): pide seguir donde quedó, hasta 2 veces. */
export async function continueAnswerNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
  const ctx = runContext(config);
  const emit = emitter(config);
  let full = partialAnswer(state.reply!);
  let stats = state.stats;
  let complete = false;
  for (let round = 0; round < 2 && !ctx.isCancelled(); round++) {
    emit({ type: 'progress', message: 'La respuesta es larga: continuando donde quedó…' });
    const sent = [
      ...state.messages,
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
    complete = !isTruncated(reply);
    if (complete) break;
  }
  if (ctx.isCancelled()) return { cancelled: true, stats };
  return { reply: null, stats, final: { answer: full.trim() + (complete ? '' : CUT_NOTICE), sources: [] } };
}
