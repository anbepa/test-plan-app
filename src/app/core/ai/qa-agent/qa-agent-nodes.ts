/** Nodos del grafo del Agente de QA: ruteo, modelo, texto, herramientas, aprobación y continuación. */
import { isQuotaError } from '../ai-quota';
import { type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { QA_AGENT_PROMPTS } from '../../config/qa-agent-prompts.config';
import { addUsage, isTruncated, parseArgs, partialAnswer, rawCalls, replyText } from '../agent-kit/create-agent-graph';
import { parseToolArgs, toModelTool } from '../agent-kit/tool-definition';
import { PROVIDER_TOOL_CALLS } from '../gateway-chat-model';
import { clip, joinContinuation, looksLikeIntent } from '../hu-agent-runner';
import { cleanDomains, mentionedWorkItemId, routeByKeywords } from './qa-agent-tools';
import { CODE_DOMAIN, CODE_MODEL_TOOLS, HU_CHANGES_TOOL, OPEN_REPO_TOOL } from './tools/code.tools';
import { mentionedRepo } from './code-repo';
import { selectDomainsTool } from './tools/common.tools';
import { partialJsonString } from '../chat-stream';
import { answerObjection, freshStatusTool, pendingActionsFor, runCall } from './qa-agent-calls';
import { withDraftCalls } from './qa-agent-draft';
import { AUTOMATION_DOMAIN } from './tools/automation.tools';
import {
  budgetFor,
  compact,
  emitter,
  type QaAgentGraphState,
  type QaAgentRunContext,
  runContext,
  type Update,
} from './qa-agent-state';

/** Herramientas que ve el modelo: comunes + las de los dominios elegidos (+ código si aplica). */
export function toolsFor(ctx: QaAgentRunContext, domains: readonly string[]): unknown[] {
  const tools: unknown[] = ctx.registry.modelTools(domains);
  return domains.includes(CODE_DOMAIN) && ctx.openCode
    ? [...tools, HU_CHANGES_TOOL, OPEN_REPO_TOOL, ...CODE_MODEL_TOOLS]
    : tools;
}

export function stepsFor(domains: readonly string[]): number {
  return budgetFor(domains).steps;
}

export function systemFor(ctx: QaAgentRunContext, domains: readonly string[]): SystemMessage {
  return new SystemMessage(QA_AGENT_PROMPTS.SYSTEM(domains, stepsFor(domains), !!ctx.openCode));
}

// ─── Nodos ────────────────────────────────────────────────────────────────────

/** Elige los dominios: palabras clave; si no hay pista, los de la conversación o una llamada corta. */
export async function routeNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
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

export async function agentNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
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

export function textNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Update {
  const answer = replyText(state.reply!).trim();
  // Igual que con answer: un estado de memoria o una conclusión sin consultar las fuentes se devuelve una vez.
  const objection = answer && !state.overBudget ? answerObjection(answer, state, runContext(config)) : null;
  if (objection) {
    return { reply: null, messages: [new AIMessage(answer), new HumanMessage(objection)] };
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
export async function toolsNode(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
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
export function approvalNode(): Update {
  return {};
}

/** Respuesta larga que se cortó: pide seguir donde quedó, hasta 2 veces. */
export async function continueAnswer(state: QaAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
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
