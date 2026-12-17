import {
  HU_AGENT_BUDGET,
  HU_AGENT_CODE_TOOLS,
  HU_AGENT_CODE_TOOL_NAMES,
  HU_AGENT_OWN_TOOLS,
  HU_AGENT_PROMPTS,
} from '../config/hu-agent-prompts.config';
import { ChatMessage, LlmUsage } from './code-agent-runner';
import { partialJsonString } from './chat-stream';
import { DetailedTestCase } from '@shared/models/hu-data.model';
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
  /** Cuándo el generador guardó el contexto técnico: los hechos anteriores se marcan para verificar. */
  contextUpdatedAt?: string | null;
  notes: string[];
  history: HuChatTurn[];
}

/** Acceso al código en vivo, abierto solo si el agente lo necesita (ahorra llamadas). */
export interface HuCodeAccess {
  label: string;
  runTool(name: string, args: unknown): Promise<string>;
}

export interface HuAgentGateway {
  /** onText: texto de la respuesta mientras se escribe (si el proveedor permite streaming). */
  llm(
    messages: ChatMessage[],
    options: { tools: unknown[]; forceTool?: string; onText?: (text: string) => void },
  ): Promise<{ message: ChatMessage; usage?: LlmUsage; truncated?: boolean }>;
  /** null si la HU no tiene origen de código. */
  openCode: (() => Promise<HuCodeAccess>) | null;
}

export type HuAgentEvent =
  | { type: 'plan'; steps: string[]; needsCode: boolean }
  | { type: 'tool'; message: string }
  | { type: 'progress'; message: string }
  | { type: 'note'; note: string }
  | { type: 'proposal'; changes: ScenarioChange[] }
  /** Borrador de la respuesta mientras el modelo la escribe ('' = se reinicia en un nuevo paso). */
  | { type: 'draft'; text: string };

export interface HuAgentAnswer {
  answer: string;
  sources: string[];
  plan: string[];
  newNotes: string[];
  proposal?: HuScenarioProposal;
  stats: HuAgentStats;
}

export interface HuAgentStats {
  llmCalls: number;
  toolCalls: number;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  deep?: boolean;
  cachedTokens?: number;
}

export class HuAgentRunner {
  constructor(private gateway: HuAgentGateway) {}

  /**
   * Una respuesta larga (varios diagramas y queries) puede cortarse: se le pide al modelo que siga
   * exactamente donde quedó, hasta 2 veces, y se unen los pedazos quitando lo que repita.
   */
  private async continueAnswer(
    messages: ChatMessage[],
    tools: unknown[],
    partial: string,
    emit: (event: HuAgentEvent) => void,
    isCancelled: () => boolean,
    addUsage: (usage?: LlmUsage) => void,
  ): Promise<string> {
    let full = partial;
    for (let round = 0; round < 2 && !isCancelled(); round++) {
      emit({ type: 'progress', message: 'La respuesta es larga: continuando donde quedó…' });
      const sent: ChatMessage[] = [
        ...compactToolResults(messages),
        { role: 'assistant', content: full },
        { role: 'user', content: HU_AGENT_PROMPTS.CONTINUE_CUT(full.slice(-300)) },
      ];
      let reply: ChatMessage;
      let truncated = false;
      try {
        const result = await this.gateway.llm(sent, {
          tools,
          onText: (text) => {
            if (!isCancelled()) emit({ type: 'draft', text: joinContinuation(full, text) });
          },
        });
        addUsage(result.usage);
        reply = result.message;
        truncated = !!result.truncated;
      } catch {
        break;
      }
      const answerCall = (reply.tool_calls || []).find((call) => call?.function?.name === 'answer');
      const piece = answerCall
        ? partialJsonString(answerCall.function.arguments || '', 'answer')
        : String(reply.content || '');
      if (!piece.trim()) break;
      full = joinContinuation(full, piece);
      if (!truncated) break;
    }
    return full.trim();
  }

  async ask(
    question: string,
    hu: HuAgentHu,
    memory: HuAgentMemory,
    emit: (event: HuAgentEvent) => void = () => {},
    isCancelled: () => boolean = () => false,
    /** deep: "Pensar a fondo" (plan obligatorio y verificación). Sin él, el modelo elige el esfuerzo. */
    options: { deep?: boolean } = {},
  ): Promise<HuAgentAnswer | null> {
    const deep = !!options.deep;
    const startedAt = Date.now();
    const stats: HuAgentStats = {
      llmCalls: 0,
      toolCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      durationMs: 0,
      cachedTokens: 0,
    };
    const hasCode = !!this.gateway.openCode;
    const tools = [...HU_AGENT_OWN_TOOLS, ...(hasCode ? HU_AGENT_CODE_TOOLS : [])];
    const newNotes: string[] = [];
    // Un hecho ⚠ que se vuelve a confirmar se guarda de nuevo (renueva su fecha); uno vigente no se repite.
    const annotated = annotateNotes(memory.notes, memory.contextUpdatedAt);
    const knownNotes = new Set(memory.notes.filter((_, i) => !annotated[i].includes('⚠ verificar')).map(normalizeNote));
    let plan: string[] = [];
    let code: Promise<HuCodeAccess> | null = null;
    let toolOutputChars = 0;
    const sources = new Set<string>();
    const baseCases = hu.cases || [];
    let workingCases = baseCases;
    const proposedChanges: ScenarioChange[] = [];

    const messages: ChatMessage[] = [
      { role: 'system', content: HU_AGENT_PROMPTS.SYSTEM(hasCode, HU_AGENT_BUDGET.maxSteps, deep) },
      {
        role: 'user',
        content: HU_AGENT_PROMPTS.CONTEXT(
          hu,
          clip(memory.technicalContext, HU_AGENT_BUDGET.maxContextChars),
          annotateNotes(memory.notes, memory.contextUpdatedAt),
          hasCode ? 'disponible para leer en vivo con las herramientas' : 'no disponible',
        ),
      },
      { role: 'assistant', content: 'Entendido. Tengo la HU, sus escenarios y la memoria. ¿Cuál es la pregunta?' },
      ...recentHistory(memory.history, HU_AGENT_BUDGET.historyTurns),
      { role: 'user', content: question.trim() },
    ];

    const finish = (answer: string, extraSources: string[] = []): HuAgentAnswer => {
      extraSources.forEach((source) => source && sources.add(String(source)));
      stats.durationMs = Date.now() - startedAt;
      stats.deep = deep;
      const proposal: HuScenarioProposal | undefined = proposedChanges.length
        ? {
            changes: proposedChanges,
            cases: workingCases,
            baseSignature: scenariosSignature(baseCases),
            status: 'pending',
          }
        : undefined;
      return {
        answer: answer.trim(),
        sources: Array.from(sources).slice(0, 20),
        plan,
        newNotes,
        stats,
        ...(proposal ? { proposal } : {}),
      };
    };

    let textNudged = false;
    let editNudged = false;
    // Sin propuesta registrada, una respuesta que dice haber propuesto cambios o que le faltan las
    // herramientas de la matriz es un error del modelo: se le recuerda una vez que sí las tiene.
    // Con una propuesta pendiente de turnos anteriores, "aplícala con el botón" es correcto: solo cuenta la falta de herramientas.
    const pendingBefore = memory.history.some((turn) => turn.proposal?.status === 'pending');
    const needsEditNudge = (text: string) =>
      !editNudged && !proposedChanges.length && claimsMissingProposal(text, pendingBefore);
    // Si se agota el presupuesto antes de emitir una edición pedida, hay unos pasos extra (sin código) para emitirla.
    const addUsage = (usage?: LlmUsage) => {
      stats.llmCalls++;
      stats.promptTokens += usage?.prompt_tokens || 0;
      stats.completionTokens += usage?.completion_tokens || 0;
      stats.cachedTokens =
        (stats.cachedTokens || 0) +
        (usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? 0);
    };
    let graceLeft = -1;
    const wantsEdit = () =>
      !proposedChanges.length && (plan.join(' ').includes('edit_scenarios') || asksMatrixEdit(question));
    for (
      let step = 1;
      step <= HU_AGENT_BUDGET.maxSteps + 1 + (graceLeft >= 0 ? HU_AGENT_BUDGET.editGraceSteps : 0);
      step++
    ) {
      if (isCancelled()) return null;
      let overBudget =
        step > HU_AGENT_BUDGET.maxSteps ||
        Date.now() - startedAt > HU_AGENT_BUDGET.maxDurationMs ||
        toolOutputChars > HU_AGENT_BUDGET.maxToolOutputChars;
      if (overBudget && graceLeft === -1 && wantsEdit()) {
        graceLeft = HU_AGENT_BUDGET.editGraceSteps;
        messages.push({ role: 'user', content: HU_AGENT_PROMPTS.EDIT_GRACE });
      }
      const inGrace = overBudget && graceLeft > 0 && !proposedChanges.length;
      if (inGrace) {
        graceLeft--;
        overBudget = false;
      }
      if (overBudget) messages.push({ role: 'user', content: HU_AGENT_PROMPTS.FORCE_ANSWER });

      // Pensar a fondo: el primer paso es el plan. Modo rápido: el modelo decide si responde directo o investiga.
      // Solo se fuerza answer al final. Forzar "plan" al inicio hacía que DeepSeek viera únicamente esa
      // herramienta, lo razonara ("solo tengo plan") y en los pasos siguientes creyera que no podía editar.
      const forceTool = overBudget ? 'answer' : undefined;
      emit({
        type: 'progress',
        message:
          step === 1
            ? deep
              ? 'Planificando…'
              : 'Pensando…'
            : overBudget
              ? 'Redactando la respuesta…'
              : `Paso ${step}: razonando…`,
      });
      emit({ type: 'draft', text: '' });
      const {
        message: reply,
        usage,
        truncated,
      } = await this.gateway.llm(compactToolResults(messages), {
        tools,
        forceTool,
        onText: (text) => {
          if (!isCancelled()) emit({ type: 'draft', text });
        },
      });
      if (isCancelled()) return null;
      addUsage(usage);

      // Respuesta larga que se cortó (máximo de tokens o tiempo del servidor): se pide que siga donde quedó.
      if (truncated) {
        const answerCall = (reply.tool_calls || []).find((call) => call?.function?.name === 'answer');
        const partial = (
          answerCall ? partialJsonString(answerCall.function.arguments || '', 'answer') : reply.content || ''
        ).trim();
        if (partial.length >= HU_AGENT_BUDGET.minPlainAnswerChars) {
          const full = await this.continueAnswer(messages, tools, partial, emit, isCancelled, addUsage);
          if (isCancelled()) return null;
          return finish(full);
        }
      }

      const calls = (reply.tool_calls || []).filter((call) => call?.function?.name);
      if (!calls.length) {
        const text = (reply.content || '').trim();
        // Un texto corto suele ser un aviso de intención ("La reviso.") y no la respuesta:
        // se le pide una vez que siga con herramientas o que llame a answer.
        if (text && !overBudget && needsEditNudge(text)) {
          editNudged = true;
          messages.push({ role: 'assistant', content: text });
          messages.push({ role: 'user', content: HU_AGENT_PROMPTS.EDIT_NUDGE });
          continue;
        }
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
          if (answer && !overBudget && needsEditNudge(answer)) {
            editNudged = true;
            result = HU_AGENT_PROMPTS.EDIT_NUDGE;
          } else if (answer) {
            return finish(answer, Array.isArray(args.sources) ? args.sources : []);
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
          result = HU_AGENT_PROMPTS.PLAN_RESULT(needsCode, hasCode);
        } else if (name === 'remember') {
          const fact = String(args.fact || '')
            .trim()
            .slice(0, 400);
          if (fact && !knownNotes.has(normalizeNote(fact))) {
            knownNotes.add(normalizeNote(fact));
            newNotes.push(`[${new Date().toISOString().slice(0, 10)}] ${fact}`);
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
            proposedChanges.push(...edit.changes);
            emit({ type: 'proposal', changes: [...proposedChanges] });
            result =
              `Propuesta registrada: ${edit.changes.length} cambio(s). Con ella la matriz queda en ${workingCases.length} escenario(s); ` +
              'si haces otra edición, usa la numeración nueva. El QA debe aplicarla con el botón: en answer resume lo propuesto y pídele que lo revise.';
          }
        } else if (HU_AGENT_CODE_TOOL_NAMES.has(name)) {
          if (!this.gateway.openCode) {
            result = HU_AGENT_PROMPTS.NO_CODE;
          } else if (overBudget || inGrace) {
            result = inGrace
              ? 'Presupuesto de investigación agotado: no leas más código; emite la propuesta con edit_scenarios.'
              : 'Presupuesto agotado. Llama a answer ahora.';
          } else {
            let access: HuCodeAccess | null = null;
            try {
              if (!code) {
                emit({ type: 'progress', message: 'Abriendo el código de la HU…' });
                code = this.gateway.openCode();
              }
              access = await code;
            } catch (error: unknown) {
              result = `No se pudo abrir el código de la HU (${errorText(error)}). Responde con la memoria usando answer y aclara qué no se pudo verificar.`;
            }
            if (access) {
              try {
                stats.toolCalls++;
                result = await access.runTool(name, args);
                collectSources(name, args, result).forEach((source) => sources.add(source));
              } catch (error: unknown) {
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

    return finish(
      'No logré completar la respuesta dentro del presupuesto. Intenta con una pregunta más concreta (pantalla, campo o criterio).',
    );
  }
}

/** Últimos turnos de la conversación (solo pregunta y respuesta, sin trazas de herramientas). */
export function recentHistory(history: HuChatTurn[], turns: number): ChatMessage[] {
  const recent = history.filter((turn) => turn.content?.trim()).slice(-turns * 2);
  return recent.map((turn, index) => {
    const last = index >= recent.length - 2;
    const max =
      turn.role === 'assistant'
        ? last
          ? HU_AGENT_BUDGET.historyLastAnswerChars
          : HU_AGENT_BUDGET.historyAnswerChars
        : last
          ? HU_AGENT_BUDGET.historyLastQuestionChars
          : HU_AGENT_BUDGET.historyQuestionChars;
    return { role: turn.role, content: clip(turn.content, max) + proposalNote(turn.proposal) };
  });
}

/** Cada paso reenvía la conversación: solo los últimos resultados de herramientas viajan completos. */
export function compactToolResults(messages: ChatMessage[]): ChatMessage[] {
  const toolIndexes = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
  const old = new Set(toolIndexes.slice(0, Math.max(0, toolIndexes.length - HU_AGENT_BUDGET.keepRecentToolResults)));
  if (!old.size) return messages;
  return messages.map((m, i) => {
    const content = typeof m.content === 'string' ? m.content : '';
    if (!old.has(i) || content.length <= HU_AGENT_BUDGET.oldToolResultChars) return m;
    return {
      ...m,
      content: `${content.slice(0, HU_AGENT_BUDGET.oldToolResultChars)}\n…[resultado anterior recortado; si lo necesitas, vuelve a pedirlo o guarda lo útil con remember]`,
    };
  });
}

const PROPOSAL_STATUS: Record<HuScenarioProposal['status'], string> = {
  pending: 'pendiente de que el QA la aplique',
  applied: 'el QA la aplicó y ya está guardada en la matriz',
  discarded: 'el QA la descartó',
  expired: 'no se aplicó porque la matriz cambió antes',
};

function proposalNote(proposal?: HuScenarioProposal): string {
  if (!proposal?.changes?.length) return '';
  const list = proposal.changes
    .slice(0, 12)
    .map((c) => `${c.target}: ${c.detail}`)
    .join('; ');
  return `\n[Propuesta de cambios a la matriz (${PROPOSAL_STATUS[proposal.status] || proposal.status}): ${list}]`;
}

/** Escenarios de la matriz en una línea cada uno (título + resultado esperado), para el prompt. */
export function compactScenarios(cases: { title?: string; expectedResults?: string }[], maxChars = 6000): string {
  return clip(
    cases
      .map(
        (tc, index) =>
          `${index + 1}. ${tc.title || '(sin título)'}${tc.expectedResults ? ` → ${String(tc.expectedResults).replace(/\s+/g, ' ').slice(0, 220)}` : ''}`,
      )
      .join('\n'),
    maxChars,
  );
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

function collectSources(name: string, args: any, _result: string): string[] {
  if (name === 'read_files' && Array.isArray(args.files)) {
    return args.files
      .map((file: any) => {
        const lines = file?.start_line ? `:${file.start_line}${file.end_line ? `-${file.end_line}` : ''}` : '';
        return `${args.repo ? `${args.repo}:` : ''}${file?.path || ''}${lines}`;
      })
      .filter((source: string) => source && !/^:/.test(source));
  }
  if (name === 'diff_file' && args.path) return [`${args.repo ? `${args.repo}:` : ''}${args.path} (diff)`];
  if (name === 'read_app_file' && args.path) return [`${args.repo}:${args.path}`];
  return [];
}

/**
 * La respuesta afirma haber dejado una propuesta ("revísalo y aplícalo con el botón") o dice que no tiene
 * las herramientas de la matriz / que no llegó a emitir la propuesta.
 */
export function claimsMissingProposal(text: string, pendingProposal = false): boolean {
  const t = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (
    /\b(read_scenarios|edit_scenarios)\b/.test(t) ||
    /no (alcance a|llego a|pude|logre) (emitir|registrar|proponer|escribir|editar|modificar|cambiar)/.test(t) ||
    /herramienta[^.\n]{0,80}no (esta|estan|estuvo|estuvieron) disponible/.test(t) ||
    /\bsolo tengo `?plan`?/.test(t)
  )
    return true;
  return (
    !pendingProposal &&
    (/\b(revisal[oa]s? y aplical[oa]s?|aplical[oa]s? con el boton)\b/.test(t) || /\bpropuse\b/.test(t))
  );
}

/** El QA pide cambiar la matriz (agregar, quitar, dejar, reemplazar… escenarios, pasos o precondiciones). */
export function asksMatrixEdit(question: string): boolean {
  const t = question
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return (
    /\b(agreg|anad|modific|cambi|elimin|borr|quit|crea|dej[aeo]|reemplaz|actualiz|aplic|edit|corrig|ajust)\w*/.test(
      t,
    ) && /(escenario|matriz|paso|\bcp ?\d|plan de prueba|precondicion)/.test(t)
  );
}

/** "La reviso.", "Voy a buscar…": anuncia trabajo en vez de responder. */
export function looksLikeIntent(text: string): boolean {
  const value = String(text || '').trim();
  if (value.length >= HU_AGENT_BUDGET.minPlainAnswerChars) return false;
  return (
    /\b(l[oa]s? reviso|lo verifico|lo busco|voy a|vamos a|d[eé]jame|perm[ií]teme|procedo a|a continuaci[oó]n (reviso|busco|leo)|ahora (reviso|busco|leo|verifico)|reviso (el|la|los|las)|busco (el|la|los|las)|empiezo por)\b/i.test(
      value,
    ) || /:\s*$/.test(value)
  );
}

function errorText(error: any): string {
  return error?.error?.message || error?.message || 'error';
}

/** Fecha con la que se guardó un hecho ("[2026-12-15] …"); null en hechos antiguos sin fecha. */
export function noteDate(note: string): string | null {
  return String(note || '').match(/^\[(\d{4}-\d{2}-\d{2})\]/)?.[1] || null;
}

const STALE_NOTE_DAYS = 30;

/** Marca ⚠ los hechos sin fecha, anteriores al último contexto técnico o de más de 30 días. */
export function annotateNotes(notes: string[], contextUpdatedAt?: string | null, now = new Date()): string[] {
  const contextDay = contextUpdatedAt ? String(contextUpdatedAt).slice(0, 10) : null;
  const limit = new Date(now.getTime() - STALE_NOTE_DAYS * 86_400_000).toISOString().slice(0, 10);
  return notes.map((note) => {
    const day = noteDate(note);
    const stale = !day || (contextDay && day < contextDay) || day < limit;
    return stale
      ? `${note} ⚠ verificar (${!day ? 'sin fecha' : contextDay && day < contextDay ? 'anterior al último contexto técnico' : `más de ${STALE_NOTE_DAYS} días`})`
      : note;
  });
}

function normalizeNote(note: string): string {
  return String(note || '')
    .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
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

/** Une la continuación al texto cortado, quitando lo que el modelo repita del final (hasta 400 caracteres). */
export function joinContinuation(previous: string, next: string): string {
  const piece = next.replace(/^\s*(continúo|continuo|continuando)[^\n]*\n/i, '');
  const max = Math.min(400, previous.length, piece.length);
  for (let size = max; size >= 12; size--) {
    if (previous.endsWith(piece.slice(0, size))) return previous + piece.slice(size);
  }
  // Si el corte quedó en medio de una línea, la continuación sigue esa línea.
  return previous + piece;
}
