import { QA_AGENT_PROMPTS } from '../../config/qa-agent-prompts.config';
import { parseArgs } from '../agent-kit/create-agent-graph';
import { executeTool } from '../agent-kit/tool-definition';
import type { ToolCall } from '../code-agent-runner';
import { normalizeNote } from '../hu-agent-runner';
import type { QaAgentGraphState, QaAgentRunContext } from './qa-agent-graph';
import type { QaAgentEvent } from './qa-agent.models';
import { cleanDomains } from './qa-agent-tools';
import { CODE_DOMAIN, codeSources, isCodeTool } from './tools/code.tools';

/** Ejecución de cada llamada del modelo dentro del nodo `tools` del Agente de QA. */

export interface CallOutcome {
  result: string;
  update?: Partial<QaAgentGraphState>;
  sources?: string[];
  final?: { answer: string; sources: string[] };
}

interface CallScope {
  state: QaAgentGraphState;
  ctx: QaAgentRunContext;
  emit: (event: QaAgentEvent) => void;
}

export async function runCall(call: ToolCall, scope: CallScope): Promise<CallOutcome> {
  const name = call.function.name;
  const raw = parseArgs(call.function.arguments);
  const common = runCommonTool(name, raw, scope);
  if (common) return common;
  if (isCodeTool(name)) return runCodeTool(name, raw, scope);

  const { state, ctx, emit } = scope;
  const def = ctx.registry.get(name);
  if (!def || !state.domains.includes(def.domain)) {
    return { result: `Herramienta no disponible: ${name}. Si la necesitas, llama antes a switch_domains.` };
  }
  emit({ type: 'tool', message: def.description.split('.')[0] });
  state.stats.toolCalls++;
  const result = await executeTool(def, raw, ctx.toolCtx);
  return { result: result.ok ? String(result.data) : `Error: ${result.error}` };
}

/** Herramientas comunes: cambian el estado del grafo. null si no es una de ellas. */
function runCommonTool(name: string, raw: Record<string, unknown>, { state, emit }: CallScope): CallOutcome | null {
  switch (name) {
    case 'answer': {
      const answer = String(raw['answer'] || '').trim();
      if (!answer) return { result: 'La respuesta llegó vacía: vuelve a llamar a answer con el texto.' };
      const sources = Array.isArray(raw['sources']) ? raw['sources'].map(String) : [];
      return { result: '', sources, final: { answer, sources } };
    }
    case 'plan': {
      const steps = listOf(raw['steps']).slice(0, 4);
      emit({ type: 'plan', steps });
      return { result: 'Plan registrado. Sigue con el primer paso.', update: { plan: steps } };
    }
    case 'remember': {
      const fact = String(raw['fact'] || '')
        .trim()
        .slice(0, 400);
      if (!fact || state.facts.some((f) => normalizeNote(f) === normalizeNote(fact)))
        return { result: 'Ya lo recordaba.' };
      emit({ type: 'note', note: fact });
      return {
        result: 'Guardado en el contexto de la conversación.',
        update: { facts: [...state.facts, fact].slice(-25) },
      };
    }
    case 'switch_domains': {
      const domains = cleanDomains(listOf(raw['domains']));
      if (!domains.length) return { result: 'Dominios no válidos. Usa: azure, plan, codigo.' };
      emit({ type: 'domains', domains });
      const workItemId = Number(raw['work_item_id']) || state.workItemId;
      return { result: `Herramientas activas: ${domains.join(', ')}.`, update: { domains, workItemId } };
    }
    default:
      return null;
  }
}

function listOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).map((item) => String(item).trim()).filter(Boolean);
}

/** Lecturas de código: se abre el código de la HU activa una sola vez por pregunta. */
async function runCodeTool(
  name: string,
  args: Record<string, unknown>,
  { state, ctx, emit }: CallScope,
): Promise<CallOutcome> {
  if (!ctx.openCode || !state.domains.includes(CODE_DOMAIN) || !state.workItemId)
    return { result: QA_AGENT_PROMPTS.NO_CODE };
  if (state.overBudget) return { result: 'Presupuesto agotado. Llama a answer ahora.' };
  const workItemId = state.workItemId;
  try {
    let access = ctx.code.get(workItemId);
    if (!access) {
      emit({ type: 'progress', message: `Abriendo el código de la HU ${workItemId}…` });
      access = ctx.openCode(workItemId);
      ctx.code.set(workItemId, access);
    }
    state.stats.toolCalls++;
    const result = await (await access).runTool(name, args);
    return { result, sources: codeSources(name, args) };
  } catch (error: unknown) {
    return { result: `No se pudo ejecutar ${name}: ${error instanceof Error ? error.message : 'error'}.` };
  }
}
