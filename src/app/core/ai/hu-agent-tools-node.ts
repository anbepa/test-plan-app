/** Nodo de herramientas del agente de la HU: consultas de código, propuestas de escenarios y respuesta. */
import { type LangGraphRunnableConfig } from '@langchain/langgraph';
import { AIMessage, type BaseMessage, ToolMessage } from '@langchain/core/messages';
import { HU_AGENT_BUDGET, HU_AGENT_CODE_TOOL_NAMES, HU_AGENT_PROMPTS } from '../config/hu-agent-prompts.config';
import type { ToolCall } from './code-agent-runner';
import { PROVIDER_TOOL_CALLS } from './gateway-chat-model';
import { createLimiter, errorText, parseArgs, rawCalls, replyText as text } from './agent-kit/create-agent-graph';
import { applyScenarioOps, describeScenarios } from './hu-scenario-ops';
import type { HuAgentEvent, HuAgentStats, HuCodeAccess } from './hu-agent-runner';
import { clip, normalizeNote, claimsMissingProposal } from './hu-agent-runner';
import { emitter, type HuAgentGraphState, type HuAgentRunContext, runContext, type Update } from './hu-agent-state';

/** Herramientas de código que se ejecutan a la vez cuando el modelo pide varias en el mismo paso. */
const CODE_TOOL_CONCURRENCY = 3;

/** Ejecuta las herramientas pedidas. Las de código (lecturas) corren en paralelo. */
export async function toolsNode(state: HuAgentGraphState, config: LangGraphRunnableConfig): Promise<Update> {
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
      const answer = String(args['answer'] || '').trim();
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
        (Array.isArray(args['sources']) ? args['sources'] : []).forEach((s: unknown) => s && sources.add(String(s)));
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
      plan = (Array.isArray(args['steps']) ? args['steps'] : [])
        .map((s: unknown) => String(s).trim())
        .filter(Boolean)
        .slice(0, 4);
      const needsCode = !!args['needs_code'];
      emit({ type: 'plan', steps: plan, needsCode });
      result = HU_AGENT_PROMPTS.PLAN_RESULT(needsCode, ctx.hasCode);
    } else if (name === 'remember') {
      const fact = String(args['fact'] || '')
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
        describeScenarios(workingCases, Array.isArray(args['cases']) ? args['cases'] : undefined) +
        (proposedChanges.length
          ? '\n\n(Incluye los cambios que propusiste en esta respuesta; la numeración ya es la nueva.)'
          : '');
    } else if (name === 'edit_scenarios') {
      const edit = applyScenarioOps(workingCases, Array.isArray(args['operations']) ? args['operations'] : []);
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
  const { acquire: slot, release } = createLimiter(CODE_TOOL_CONCURRENCY);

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
        const firstUse = !ctx.code;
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
          // La primera lectura lleva la lista de cambios de la HU: sin ella buscaría a ciegas.
          const changes = firstUse ? access.changes?.({ maxFiles: 15 }) : undefined;
          return changes ? `${changes}\n\nRESULTADO DE ${name}:\n${result}` : result;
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

// ─── Utilidades ───────────────────────────────────────────────────────────────

function collectSources(name: string, args: Record<string, unknown>): string[] {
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
