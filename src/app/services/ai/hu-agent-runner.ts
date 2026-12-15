import { HU_AGENT_BUDGET, HU_AGENT_CODE_TOOLS, HU_AGENT_CODE_TOOL_NAMES, HU_AGENT_OWN_TOOLS, HU_AGENT_PROMPTS } from '../../config/hu-agent-prompts.config';
import { ChatMessage, LlmUsage, compactOldToolResults } from './code-agent-runner';
import { DetailedTestCase } from '../../models/hu-data.model';
import { ScenarioChange, applyScenarioOps, describeScenarios, scenariosSignature } from './hu-scenario-ops';

/**
 * Agente de preguntas de la HU: cerebro (LLM) + memoria + herramientas + ciclo autónomo con plan.
 * Sin dependencias de Angular para poder probar el razonamiento con un LLM simulado.
 */

export interface HuAgentHu {
  id: string;
  title: string;
  description: string;
  criteria: string;
  /** Escenarios de la matriz en texto compacto. */
  scenarios: string;
  /** Matriz completa: la leen y editan read_scenarios / edit_scenarios. */
  cases?: DetailedTestCase[];
}

/** Cambios a la matriz que el agente propone y el QA aplica o descarta. */
export interface HuScenarioProposal {
  changes: ScenarioChange[];
  /** Matriz completa propuesta; se descarta al guardar cuando ya no está pendiente. */
  cases?: DetailedTestCase[];
  /** Firma de la matriz sobre la que se hizo la propuesta. */
  baseSignature: string;
  status: 'pending' | 'applied' | 'discarded' | 'expired';
}

export interface HuChatTurn {
  role: 'user' | 'assistant';
  content: string;
  at?: string;
  sources?: string[];
  plan?: string[];
  proposal?: HuScenarioProposal;
  /** Cómo se respondió: modo, llamadas y tiempo (se muestra bajo la respuesta). */
  stats?: HuAgentStats;
}

/** Memoria persistente de la HU (tabla hu_agent_memory). */
export interface HuAgentMemory {
  technicalContext: string;
  notes: string[];
  history: HuChatTurn[];
}

/** Acceso al código en vivo, abierto solo si el agente lo necesita (ahorra llamadas). */
export interface HuCodeAccess {
  label: string;
  runTool(name: string, args: any): Promise<string>;
}

export interface HuAgentGateway {
  llm(messages: ChatMessage[], options: { tools: unknown[]; forceTool?: string }): Promise<{ message: ChatMessage; usage?: LlmUsage }>;
  /** null si la HU no tiene origen de código. */
  openCode: (() => Promise<HuCodeAccess>) | null;
}

export type HuAgentEvent =
  | { type: 'plan'; steps: string[]; needsCode: boolean }
  | { type: 'tool'; message: string }
  | { type: 'progress'; message: string }
  | { type: 'note'; note: string }
  | { type: 'proposal'; changes: ScenarioChange[] };

export interface HuAgentAnswer {
  answer: string;
  sources: string[];
  plan: string[];
  newNotes: string[];
  proposal?: HuScenarioProposal;
  stats: HuAgentStats;
}

export interface HuAgentStats { llmCalls: number; toolCalls: number; promptTokens: number; completionTokens: number; durationMs: number; deep?: boolean }

export class HuAgentRunner {
  constructor(private gateway: HuAgentGateway) {}

  async ask(
    question: string,
    hu: HuAgentHu,
    memory: HuAgentMemory,
    emit: (event: HuAgentEvent) => void = () => {},
    isCancelled: () => boolean = () => false,
    /** deep: "Pensar a fondo" (plan obligatorio y verificación). Sin él, el modelo elige el esfuerzo. */
    options: { deep?: boolean } = {}
  ): Promise<HuAgentAnswer | null> {
    const deep = !!options.deep;
    // Saludos y agradecimientos: respuesta local, sin gastar tokens.
    const smallTalk = smallTalkReply(question, hu);
    if (smallTalk) {
      return { answer: smallTalk, sources: [], plan: [], newNotes: [], stats: { llmCalls: 0, toolCalls: 0, promptTokens: 0, completionTokens: 0, durationMs: 0, deep } };
    }
    const startedAt = Date.now();
    const stats: HuAgentStats = { llmCalls: 0, toolCalls: 0, promptTokens: 0, completionTokens: 0, durationMs: 0 };
    const hasCode = !!this.gateway.openCode;
    const tools = [...HU_AGENT_OWN_TOOLS, ...(hasCode ? HU_AGENT_CODE_TOOLS : [])];
    const newNotes: string[] = [];
    const knownNotes = new Set(memory.notes.map(normalizeNote));
    let plan: string[] = [];
    let code: Promise<HuCodeAccess> | null = null;
    let toolOutputChars = 0;
    const sources = new Set<string>();
    const baseCases = hu.cases || [];
    let workingCases = baseCases;
    const proposedChanges: ScenarioChange[] = [];

    const messages: ChatMessage[] = [
      { role: 'system', content: HU_AGENT_PROMPTS.SYSTEM(hasCode, HU_AGENT_BUDGET.maxSteps, deep) },
      { role: 'user', content: HU_AGENT_PROMPTS.CONTEXT(hu, clip(memory.technicalContext, HU_AGENT_BUDGET.maxContextChars), memory.notes,
        hasCode ? 'disponible para leer en vivo con las herramientas' : 'no disponible') },
      { role: 'assistant', content: 'Entendido. Tengo la HU, sus escenarios y la memoria. ¿Cuál es la pregunta?' },
      ...recentHistory(memory.history, HU_AGENT_BUDGET.historyTurns),
      { role: 'user', content: question.trim() },
    ];

    const finish = (answer: string, extraSources: string[] = []): HuAgentAnswer => {
      extraSources.forEach((source) => source && sources.add(String(source)));
      stats.durationMs = Date.now() - startedAt;
      stats.deep = deep;
      const proposal: HuScenarioProposal | undefined = proposedChanges.length
        ? { changes: proposedChanges, cases: workingCases, baseSignature: scenariosSignature(baseCases), status: 'pending' }
        : undefined;
      return { answer: answer.trim(), sources: Array.from(sources).slice(0, 20), plan, newNotes, stats, ...(proposal ? { proposal } : {}) };
    };

    let textNudged = false;
    for (let step = 1; step <= HU_AGENT_BUDGET.maxSteps + 1; step++) {
      if (isCancelled()) return null;
      const overBudget = step > HU_AGENT_BUDGET.maxSteps
        || Date.now() - startedAt > HU_AGENT_BUDGET.maxDurationMs
        || toolOutputChars > HU_AGENT_BUDGET.maxToolOutputChars;
      if (overBudget) messages.push({ role: 'user', content: HU_AGENT_PROMPTS.FORCE_ANSWER });

      // Pensar a fondo: el primer paso es el plan. Modo rápido: el modelo decide si responde directo o investiga.
      const forceTool = overBudget ? 'answer' : deep && step === 1 ? 'plan' : undefined;
      emit({ type: 'progress', message: step === 1 ? (deep ? 'Planificando…' : 'Pensando…') : overBudget ? 'Redactando la respuesta…' : `Paso ${step}: razonando…` });
      const { message: reply, usage } = await this.gateway.llm(compactOldToolResults(messages), { tools, forceTool });
      if (isCancelled()) return null;
      stats.llmCalls++;
      stats.promptTokens += usage?.prompt_tokens || 0;
      stats.completionTokens += usage?.completion_tokens || 0;

      const calls = (reply.tool_calls || []).filter((call) => call?.function?.name);
      if (!calls.length) {
        const text = (reply.content || '').trim();
        // Un texto corto suele ser un aviso de intención ("La reviso.") y no la respuesta:
        // se le pide una vez que siga con herramientas o que llame a answer.
        if (text && (overBudget || textNudged || !looksLikeIntent(text))) return finish(text);
        if (text) {
          textNudged = true;
          messages.push({ role: 'assistant', content: text });
          messages.push({ role: 'user', content: HU_AGENT_PROMPTS.CONTINUE });
          continue;
        }
        messages.push({ role: 'user', content: HU_AGENT_PROMPTS.FORCE_ANSWER });
        continue;
      }

      messages.push({
        role: 'assistant',
        content: reply.content || '',
        tool_calls: calls,
        ...(reply.reasoning_content ? { reasoning_content: reply.reasoning_content } : {}),
      });

      for (const call of calls) {
        const args = parseArgs(call.function.arguments);
        const name = call.function.name;
        let result = '';

        if (name === 'answer') {
          const answer = String(args.answer || '').trim();
          if (answer) return finish(answer, Array.isArray(args.sources) ? args.sources : []);
          result = 'La respuesta llegó vacía: vuelve a llamar a answer con el texto.';
        } else if (name === 'plan') {
          plan = (Array.isArray(args.steps) ? args.steps : []).map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 4);
          const needsCode = !!args.needs_code;
          emit({ type: 'plan', steps: plan, needsCode });
          result = HU_AGENT_PROMPTS.PLAN_RESULT(needsCode, hasCode);
        } else if (name === 'remember') {
          const fact = String(args.fact || '').trim().slice(0, 400);
          if (fact && !knownNotes.has(normalizeNote(fact))) {
            knownNotes.add(normalizeNote(fact));
            newNotes.push(fact);
            emit({ type: 'note', note: fact });
          }
          result = 'Guardado en la memoria de la HU.';
        } else if (name === 'read_scenarios') {
          emit({ type: 'tool', message: 'Leyendo la matriz de escenarios' });
          result = describeScenarios(workingCases, Array.isArray(args.cases) ? args.cases : undefined)
            + (proposedChanges.length ? '\n\n(Incluye los cambios que propusiste en esta respuesta; la numeración ya es la nueva.)' : '');
        } else if (name === 'edit_scenarios') {
          const edit = applyScenarioOps(workingCases, Array.isArray(args.operations) ? args.operations : []);
          if (edit.errors.length) {
            result = `No se aplicó ninguna operación:\n- ${edit.errors.join('\n- ')}\nCorrige y vuelve a llamar a edit_scenarios (lee la matriz con read_scenarios si dudas de la numeración).`;
          } else {
            workingCases = edit.cases;
            proposedChanges.push(...edit.changes);
            emit({ type: 'proposal', changes: [...proposedChanges] });
            result = `Propuesta registrada: ${edit.changes.length} cambio(s). Con ella la matriz queda en ${workingCases.length} escenario(s); `
              + 'si haces otra edición, usa la numeración nueva. El QA debe aplicarla con el botón: en answer resume lo propuesto y pídele que lo revise.';
          }
        } else if (HU_AGENT_CODE_TOOL_NAMES.has(name)) {
          if (!this.gateway.openCode) {
            result = HU_AGENT_PROMPTS.NO_CODE;
          } else if (overBudget) {
            result = 'Presupuesto agotado. Llama a answer ahora.';
          } else {
            let access: HuCodeAccess | null = null;
            try {
              if (!code) {
                emit({ type: 'progress', message: 'Abriendo el código de la HU…' });
                code = this.gateway.openCode();
              }
              access = await code;
            } catch (error: any) {
              result = `No se pudo abrir el código de la HU (${errorText(error)}). Responde con la memoria usando answer y aclara qué no se pudo verificar.`;
            }
            if (access) {
              try {
                stats.toolCalls++;
                result = await access.runTool(name, args);
                collectSources(name, args, result).forEach((source) => sources.add(source));
              } catch (error: any) {
                result = `No se pudo ejecutar ${name}: ${errorText(error)}.`;
              }
            }
          }
        } else {
          result = `Herramienta desconocida: ${name}.`;
        }

        const clipped = clip(result, HU_AGENT_BUDGET.maxToolResultChars);
        toolOutputChars += clipped.length;
        messages.push({ role: 'tool', tool_call_id: call.id, content: clipped });
      }
    }

    return finish('No logré completar la respuesta dentro del presupuesto. Intenta con una pregunta más concreta (pantalla, campo o criterio).');
  }
}

/** Últimos turnos de la conversación (solo pregunta y respuesta, sin trazas de herramientas). */
export function recentHistory(history: HuChatTurn[], turns: number): ChatMessage[] {
  return history
    .filter((turn) => turn.content?.trim())
    .slice(-turns * 2)
    .map((turn) => ({ role: turn.role, content: clip(turn.content, 4000) + proposalNote(turn.proposal) }));
}

const PROPOSAL_STATUS: Record<HuScenarioProposal['status'], string> = {
  pending: 'pendiente de que el QA la aplique',
  applied: 'el QA la aplicó y ya está guardada en la matriz',
  discarded: 'el QA la descartó',
  expired: 'no se aplicó porque la matriz cambió antes',
};

function proposalNote(proposal?: HuScenarioProposal): string {
  if (!proposal?.changes?.length) return '';
  const list = proposal.changes.slice(0, 12).map((c) => `${c.target}: ${c.detail}`).join('; ');
  return `\n[Propuesta de cambios a la matriz (${PROPOSAL_STATUS[proposal.status] || proposal.status}): ${list}]`;
}

/** Escenarios de la matriz en una línea cada uno (título + resultado esperado), para el prompt. */
export function compactScenarios(cases: { title?: string; expectedResults?: string }[], maxChars = 6000): string {
  return clip(cases.map((tc, index) => `${index + 1}. ${tc.title || '(sin título)'}${tc.expectedResults ? ` → ${String(tc.expectedResults).replace(/\s+/g, ' ').slice(0, 220)}` : ''}`).join('\n'), maxChars);
}

/** Une notas nuevas a las existentes sin duplicados y con tope. */
export function mergeNotes(existing: string[], added: string[], max = HU_AGENT_BUDGET.maxNotes): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const note of [...added, ...existing]) {
    const key = normalizeNote(note);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(note);
  }
  return merged.slice(0, max);
}

function collectSources(name: string, args: any, result: string): string[] {
  if (name === 'read_files' && Array.isArray(args.files)) {
    return args.files.map((file: any) => {
      const lines = file?.start_line ? `:${file.start_line}${file.end_line ? `-${file.end_line}` : ''}` : '';
      return `${args.repo ? `${args.repo}:` : ''}${file?.path || ''}${lines}`;
    }).filter((source: string) => source && !/^:/.test(source));
  }
  if (name === 'diff_file' && args.path) return [`${args.repo ? `${args.repo}:` : ''}${args.path} (diff)`];
  if (name === 'read_app_file' && args.path) return [`${args.repo}:${args.path}`];
  return [];
}

const GREETING_WORDS = new Set(['hola', 'holi', 'buenas', 'buenos', 'buen', 'dias', 'dia', 'tardes', 'noches', 'hey', 'hi', 'hello', 'saludos', 'tal', 'estas']);
const SMALL_TALK_WORDS = new Set([...GREETING_WORDS,
  'que', 'tal', 'como', 'estas', 'vas', 'gracias', 'muchas', 'mil', 'thanks', 'ok', 'okay', 'vale', 'listo', 'perfecto',
  'genial', 'excelente', 'entendido', 'de', 'acuerdo', 'bien', 'muy', 'super', 'chao', 'chau', 'adios', 'hasta', 'luego',
  'agente', 'claude', 'bot', 'equipo', 'todo', 'y', 'tu', 'a', 'todos']);

/**
 * Charla sin pregunta ("hola", "gracias", "perfecto, gracias"): se responde sin llamar al modelo.
 * Si el mensaje trae algo más ("hola, ¿qué valida el CP2?"), va al modelo.
 */
export function smallTalkReply(question: string, hu: { id: string; title?: string }): string | null {
  const words = String(question || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean);
  if (!words.length || words.length > 8 || !words.every((word) => SMALL_TALK_WORDS.has(word))) return null;
  if (words.some((word) => GREETING_WORDS.has(word))) {
    return `¡Hola! Estoy listo para ayudarte con la HU ${hu.id}${hu.title ? ` (${hu.title})` : ''}.\n\n`
      + 'Puedo, por ejemplo:\n'
      + '- Explicarte un criterio de aceptación o un escenario de la matriz.\n'
      + '- Revisar en el código cómo se implementó una validación, de dónde sale un dato o qué consulta usa.\n'
      + '- Crear, anotar, modificar o eliminar escenarios y pasos (tú apruebas los cambios).\n\n'
      + '¿Qué necesitas?';
  }
  return `¡Con gusto! Si necesitas algo más de la HU ${hu.id}, aquí estoy.`;
}

/** "La reviso.", "Voy a buscar…": anuncia trabajo en vez de responder. */
export function looksLikeIntent(text: string): boolean {
  const value = String(text || '').trim();
  if (value.length >= HU_AGENT_BUDGET.minPlainAnswerChars) return false;
  return /\b(l[oa]s? reviso|lo verifico|lo busco|voy a|vamos a|d[eé]jame|perm[ií]teme|procedo a|a continuaci[oó]n (reviso|busco|leo)|ahora (reviso|busco|leo|verifico)|reviso (el|la|los|las)|busco (el|la|los|las)|empiezo por)\b/i.test(value)
    || /:\s*$/.test(value);
}

function errorText(error: any): string {
  return error?.error?.message || error?.message || 'error';
}

function normalizeNote(note: string): string {
  return String(note || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function clip(text: string, max: number): string {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}\n…[recortado]` : value;
}

function parseArgs(raw: string): any {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}
