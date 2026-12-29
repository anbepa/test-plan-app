import type { ChangesFilter } from './code-agent-changes';
import { HU_AGENT_BUDGET } from '../config/hu-agent-prompts.config';
import { ChatMessage, LlmUsage } from './code-agent-runner';
import { DetailedTestCase } from '@domain/models/hu-data.model';
import { ScenarioChange } from './hu-scenario-ops';

/**
 * Agente de preguntas de la HU: cerebro (LLM) + memoria + herramientas + ciclo autónomo con plan.
 * Tipos, contrato y utilidades puras; el ciclo está en hu-agent-graph.ts (LangGraph.js).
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
  /** Qué cambió la HU (PRs, ramas y archivos). Falta si se abrió un repo por su nombre. */
  changes?(filter?: ChangesFilter): string;
  /** Últimos commits del repo. Falta si se abrió el código de una HU. */
  commits?(branch?: string): Promise<string>;
}

export interface HuAgentGateway {
  /** onText: texto de la respuesta mientras se escribe (si el proveedor permite streaming). */
  llm(
    messages: ChatMessage[],
    options: { tools: unknown[]; forceTool?: string; onText?: (text: string) => void; thinking?: boolean },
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
  effort?: string;
  cachedTokens?: number;
  autoModel?: string;
}

/**
 * Punto de entrada del agente. El ciclo (razonar → herramientas → responder) es un grafo de
 * LangGraph.js (hu-agent-graph.ts) que se carga solo cuando el QA hace la primera pregunta,
 * para no sumar LangGraph al resto de la app.
 */
export class HuAgentRunner {
  constructor(private gateway: HuAgentGateway) {}

  async ask(
    question: string,
    hu: HuAgentHu,
    memory: HuAgentMemory,
    emit: (event: HuAgentEvent) => void = () => {},
    isCancelled: () => boolean = () => false,
    /** deep: plan obligatorio y verificación (DeepSeek). Sin él, el modelo investiga solo si hace falta. */
    options: { deep?: boolean } = {},
  ): Promise<HuAgentAnswer | null> {
    const { runHuAgentGraph } = await import('./hu-agent-graph');
    return runHuAgentGraph(this.gateway, question, hu, memory, emit, isCancelled, options);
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

const EDIT_ORDER =
  '(?:agreg(?:a|ue)|anad[ea]|modifi(?:ca|que)|cambi[ae]|elimin[ae]|borr[ae]|quit[ae]|cre[ae]|dej[ae]|reempla(?:za|ce)|actuali(?:za|ce)|apli(?:ca|que)|edit[ae]|corri(?:ge|ja)|ajust[ae])';
const EDIT_INFINITIVE =
  '(?:agregar|anadir|modificar|cambiar|eliminar|borrar|quitar|crear|dejar|reemplazar|actualizar|aplicar|editar|corregir|ajustar)';
const PRONOUNS = '(?:me|se)?(?:l[eoa]s?)?';
/** «agrégale», «ajústalo»: con el pronombre pegado siempre es un pedido. */
const ORDER_WITH_PRONOUN = new RegExp(`\\b${EDIT_ORDER}(?:(?:me|se)?l[eoa]s?|me)\\b`);
/** «Agrega…», «1. Crear…», «y borra…»: el verbo abre la frase; «¿qué cambia?» o «para dejar lista» no. */
const ORDER_AT_START = new RegExp(
  `(?:^|[.,;:¿¡!?\\n(-]|\\b(?:y|ahora|favor|entonces|ok|dale|listo|mejor|tambien|matriz|cp ?\\d+)\\b)\\s*(?:${EDIT_ORDER}|${EDIT_INFINITIVE})${PRONOUNS}\\b`,
);
const WISH_TO_EDIT = new RegExp(
  `\\b(?:quiero|necesito|puedes|podrias|hay que|debes|toca|vamos a|ayudame a)\\b[^.?!\\n]{0,40}\\b${EDIT_INFINITIVE}${PRONOUNS}\\b`,
);

/**
 * El QA pide cambiar la matriz (agregar, quitar, dejar, reemplazar… escenarios, pasos o precondiciones).
 * No basta con que aparezca el verbo: «la receta para dejar lista la data del CP2» es una pregunta.
 */
export function asksMatrixEdit(question: string): boolean {
  const t = question
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return (
    /(escenario|matriz|paso|\bcp ?\d|plan de prueba|precondicion)/.test(t) &&
    [ORDER_WITH_PRONOUN, ORDER_AT_START, WISH_TO_EDIT].some((pattern) => pattern.test(t))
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

export function normalizeNote(note: string): string {
  return String(note || '')
    .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function clip(text: string, max: number): string {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}\n…[recortado]` : value;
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
