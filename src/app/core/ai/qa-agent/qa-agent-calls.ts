import type { z } from 'zod';
import { QA_AGENT_PROMPTS } from '../../config/qa-agent-prompts.config';
import { hasBrokenArgs, parseArgs } from '../agent-kit/create-agent-graph';
import {
  executeTool,
  parseToolArgs,
  toolErrorText,
  type ToolDefinition,
  type ToolRegistry,
} from '../agent-kit/tool-definition';
import { WriteRateLimiter, checkApproval, pendingAction, requiresApproval } from '../agent-kit/approval';
import type { ToolCall } from '../code-agent-runner';
import { normalizeNote, type HuCodeAccess } from '../hu-agent-runner';
import type { QaAgentGraphState, QaAgentRunContext } from './qa-agent-graph';
import type { ToolFailure } from './qa-agent-state';
import type { QaActionOutcome, QaAgentEvent, QaPendingAction, QaToolContext } from './qa-agent.models';
import { QA_DOMAINS, cleanDomains, isBroadQuestion } from './qa-agent-tools';
import {
  ALL_REPOS,
  CODE_DOMAIN,
  HU_CHANGES,
  OPEN_REPO,
  REPO_COMMITS,
  codeSources,
  isCodeTool,
} from './tools/code.tools';
import { localDate } from './local-date';
import { describeDraft, draftAfterValidation } from './qa-agent-draft';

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
  if (hasBrokenArgs(call.function.arguments)) {
    return { result: `Error: los argumentos de ${name} llegaron incompletos. Repite la llamada con el JSON completo.` };
  }
  const raw = parseArgs(call.function.arguments);
  const common = runCommonTool(name, raw, scope);
  if (common) return common;
  if (isCodeTool(name)) return runCodeTool(name, raw, scope);

  const { state, ctx, emit } = scope;
  const def = ctx.registry.get(name);
  if (!def) return { result: `Herramienta no disponible: ${name} no existe. Usa solo las herramientas de tu lista.` };
  if (requiresApproval(def.kind)) {
    if (state.domains.includes(def.domain)) return runWriteCall(def, call, scope);
    return {
      result: `Herramienta no disponible: ${name} es del dominio ${def.domain}. Llama antes a switch_domains con ["${def.domain}"].`,
    };
  }
  const before = ctx.failures.calls.get(callKey(call));
  if (before && !canRetry(before)) {
    return failed(call, scope, `No se repitió ${name}: con esos mismos datos ya falló (${before.error}).`);
  }
  emit({ type: 'tool', message: def.description.split('.')[0] });
  state.stats.toolCalls++;
  const startedAt = Date.now();
  const result = await executeTool(def, raw, withProgress(ctx.toolCtx, emit));
  if (def.longRunning) ctx.unmeteredMs += Date.now() - startedAt;
  if (!result.ok) return failed(call, scope, `Error: ${result.error}`);
  const text = String(result.data);
  if (name === 'validate_automation') {
    const automationDraft = draftAfterValidation(raw, text);
    if (automationDraft) return { result: text, update: { automationDraft } };
  }
  return { result: text };
}

// ─── Fallos ─────────────────────────────────────────────────────────────────

/** Dominios activos a la vez: más herramientas confunden al modelo y encarecen cada paso. */
const MAX_ACTIVE = 3;

/** Pasos con fallos en una pregunta desde los que se le pide al modelo dejar de insistir. */
const MANY_FAILURES = 3;

const callKey = (call: ToolCall) => `${call.function.name} ${JSON.stringify(parseArgs(call.function.arguments))}`;

/** Un servicio lento puede responder al segundo intento; un dato equivocado, no. */
const SLOW_SERVICE = /no respondió a tiempo|tardó demasiado|sin conexión/i;
const canRetry = ({ error, times }: ToolFailure) => times < 2 && SLOW_SERVICE.test(error);

/** Anota el fallo y le dice al modelo qué hacer: sin esto tiende a repetir la misma llamada. */
function failed(call: ToolCall, { state, ctx: { failures } }: CallScope, error: string): CallOutcome {
  // Varias consultas a la vez que fallan son un solo intento, no varios.
  if (failures.step !== state.step) failures.count++;
  failures.step = state.step;
  const key = callKey(call);
  const before = failures.calls.get(key);
  const failure = {
    error: before?.error ?? error.replace(/^Error: /, '').slice(0, 300),
    times: (before?.times ?? 0) + 1,
  };
  failures.calls.set(key, failure);
  const advice =
    failures.count >= MANY_FAILURES
      ? QA_AGENT_PROMPTS.STOP_INSISTING(failures.count)
      : canRetry(failure)
        ? 'Puedes repetirla una sola vez.'
        : 'No la repitas igual: corrige los datos o cambia de camino.';
  return { result: `${error.replace(/\.$/, '')}. ${advice}` };
}

// ─── Dominios y lecturas en paralelo ───────────────────────────────────────────────────

/**
 * Dominios activos después de estas llamadas: leer no tiene riesgo, así que una consulta de un dominio
 * apagado lo activa en vez de gastar un paso en switch_domains. Las escrituras sí deben pedirlo.
 */
export function domainsAfter(
  calls: readonly ToolCall[],
  { registry, openCode }: Pick<QaAgentRunContext, 'registry' | 'openCode'>,
  active: string[],
): string[] {
  const wanted = calls.flatMap(({ function: { name } }) => {
    if (isCodeTool(name)) return openCode ? [CODE_DOMAIN] : [];
    const def = registry.get(name);
    return def?.kind === 'read' ? [def.domain] : [];
  });
  if (wanted.every((domain) => active.includes(domain))) return active;
  return cleanDomains([...active, ...wanted], Math.max(MAX_ACTIVE, active.length));
}

/**
 * Consultas seguidas del mismo paso que se pueden hacer a la vez: solo leen y no cambian el estado del
 * que dependen las demás. Devuelve cuántas van juntas desde `from` (al menos una).
 */
export function parallelReads(calls: readonly ToolCall[], from: number, ctx: QaAgentRunContext): number {
  const canShare = (call: ToolCall) => {
    const name = call.function.name;
    const def = ctx.registry.get(name);
    // Las locales y validate_automation cambian el estado del grafo: van en su turno.
    return def?.kind === 'read' && !def.longRunning && !LOCAL_TOOLS.has(name) && name !== 'validate_automation';
  };
  let end = from;
  while (end < calls.length && canShare(calls[end])) end++;
  return Math.max(end - from, 1);
}

// ─── Escrituras con aprobación ──────────────────────────────────────────────

/** Límite de escrituras por conversación (10 por minuto): evita ciclos que escriban en masa. */
const writeLimiter = new WriteRateLimiter();

/**
 * Una escritura solo se ejecuta con la decisión aprobada del usuario para esa llamada y esos
 * argumentos exactos (hash). Sin decisión, rechazada o con argumentos cambiados: no se ejecuta.
 */
async function runWriteCall(
  def: ToolDefinition<z.ZodType, QaToolContext>,
  call: ToolCall,
  scope: CallScope,
): Promise<CallOutcome> {
  const { state, ctx, emit } = scope;
  // No llegó a la tarjeta: al preparar la vista previa se vio que no se podía hacer.
  const invalid = ctx.invalidWrites.get(call.id);
  if (invalid) return failed(call, scope, `Error: ${invalid} (no se le mostró al usuario)`);
  const action = state.pendingActions.find((a) => a.id === call.id);
  const decision = state.decisions.find((d) => d.id === call.id);
  const check = action
    ? checkApproval(action, decision)
    : { ok: false as const, reason: 'No se ejecutó: falta la aprobación del usuario.' };
  const title = action?.title ?? def.name;
  const record = (status: QaActionOutcome['status'], message: string, result: string): CallOutcome => {
    const outcome: QaActionOutcome = { id: call.id, tool: def.name, title, status, message };
    emit({ type: 'action', outcome });
    return { result, update: { actions: [...state.actions, outcome] } };
  };
  if (!check.ok) return record(decision && !decision.approved ? 'rejected' : 'blocked', check.reason, check.reason);
  if (!writeLimiter.tryAcquire(ctx.rateKey)) {
    const reason = 'No se ejecutó: se alcanzó el límite de acciones por minuto. Espera un momento.';
    return record('blocked', reason, reason);
  }
  emit({ type: 'tool', message: title });
  state.stats.toolCalls++;
  const result = await executeTool(def, check.args, withProgress(ctx.toolCtx, emit));
  return result.ok
    ? record('executed', String(result.data), String(result.data))
    : record('failed', result.error, `Error: ${result.error}. No se completó la acción.`);
}

/** Llamadas del paso que escriben (y cuyo dominio está activo). */
export function writeCallsIn(
  registry: ToolRegistry<QaToolContext>,
  calls: readonly ToolCall[],
  domains: readonly string[],
): ToolCall[] {
  return calls.filter((call) => {
    const def = registry.get(call.function.name);
    return !!def && requiresApproval(def.kind) && domains.includes(def.domain);
  });
}

/**
 * Acciones que verá el usuario en la tarjeta. Las que no se pueden hacer (argumentos inválidos o vista
 * previa con error) no se muestran: su error queda en `invalidWrites` y vuelve al modelo.
 */
export async function pendingActionsFor(
  { registry, toolCtx, invalidWrites }: Pick<QaAgentRunContext, 'registry' | 'toolCtx' | 'invalidWrites'>,
  calls: readonly ToolCall[],
  domains: readonly string[],
): Promise<QaPendingAction[]> {
  const actions: QaPendingAction[] = [];
  for (const call of writeCallsIn(registry, calls, domains)) {
    const def = registry.get(call.function.name)!;
    const parsed = parseToolArgs(def, parseArgs(call.function.arguments));
    if (!parsed.ok) continue;
    const args = parsed.args as Record<string, unknown>;
    const details: QaPendingAction['details'] = Object.entries(args)
      .filter(([key, value]) => value !== undefined && value !== '' && !def.hiddenArgs?.includes(key))
      .map(([key, value]) => {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        return {
          key,
          label: def.argLabels?.[key] ?? key,
          value: text,
          editable: typeof value === 'string',
          block: text.length > 160 || text.includes('\n'),
        };
      });
    if (def.preview) {
      try {
        const extra = await def.preview(args, toolCtx);
        extra.forEach((row, index) => details.push({ key: `_preview${index}`, ...row, editable: false, block: true }));
      } catch (error: unknown) {
        // Nada de pedirle al usuario que apruebe algo que va a fallar: vuelve al modelo para que lo corrija.
        invalidWrites.set(call.id, toolErrorText(error));
        continue;
      }
    }
    actions.push({
      ...pendingAction({
        id: call.id,
        tool: def.name,
        kind: def.isDanger?.(parsed.args) ? 'danger' : def.kind,
        args,
        title: def.title?.(args) ?? def.description.split('.')[0],
      }),
      details,
    });
  }
  return actions;
}

/** Las herramientas largas (generar escenarios) informan su avance en el chat. */
function withProgress(toolCtx: QaToolContext, emit: (event: QaAgentEvent) => void): QaToolContext {
  return {
    ...toolCtx,
    progress: (message) => emit({ type: 'tool', message }),
    handoff: (handoff) => emit({ type: 'handoff', handoff }),
  };
}

/** Herramientas comunes: cambian el estado del grafo. null si no es una de ellas. */
function runCommonTool(
  name: string,
  raw: Record<string, unknown>,
  { state, ctx, emit }: CallScope,
): CallOutcome | null {
  switch (name) {
    case 'answer':
      return answerOutcome(raw, state, ctx);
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
    case 'get_automation_draft':
      return { result: describeDraft(state.automationDraft, raw['path'] ? String(raw['path']) : undefined) };
    case 'switch_domains': {
      const requested = cleanDomains(listOf(raw['domains']));
      if (!requested.length) return { result: `Dominios no válidos. Usa: ${QA_DOMAINS.join(', ')}.` };
      // Agrega (los pedidos primero) sin perder los que ya estaban activos, hasta el máximo. Si ya estaban
      // todos, no se reordenan: cambiar las instrucciones obliga a pagar de nuevo toda la conversación.
      const domains = requested.every((d) => state.domains.includes(d))
        ? state.domains
        : cleanDomains([...requested, ...state.domains], Math.max(MAX_ACTIVE, state.domains.length));
      emit({ type: 'domains', domains });
      const workItemId = Number(raw['work_item_id']) || state.workItemId;
      const hint = domains.includes(CODE_DOMAIN) && workItemId ? ` Empieza por hu_changes (HU ${workItemId}).` : '';
      return { result: `Herramientas activas: ${domains.join(', ')}.${hint}`, update: { domains, workItemId } };
    }
    default:
      return null;
  }
}

function answerOutcome(raw: Record<string, unknown>, state: QaAgentGraphState, ctx: QaAgentRunContext): CallOutcome {
  const answer = String(raw['answer'] || '').trim();
  if (!answer) return { result: 'La respuesta llegó vacía: vuelve a llamar a answer con el texto.' };
  const objection = state.overBudget ? null : answerObjection(answer, state, ctx);
  if (objection) return { result: objection };
  const sources = Array.isArray(raw['sources']) ? raw['sources'].map(String) : [];
  return { result: '', sources, final: { answer, sources } };
}

/** Motivo para devolver una respuesta (una sola vez por motivo) antes de mostrarla, o null si está bien. */
export function answerObjection(
  answer: string,
  state: Pick<QaAgentGraphState, 'messages' | 'workItemId'>,
  ctx: Pick<QaAgentRunContext, 'question' | 'openCode'>,
): string | null {
  if (needsFreshStatus(ctx.question, answer, state.messages)) return QA_AGENT_PROMPTS.FRESH_STATUS;
  const unsupported = unsupportedFacts(answer, state.messages);
  if (unsupported.length) return QA_AGENT_PROMPTS.UNSUPPORTED_FACTS(unsupported);
  // Sin una HU en la conversación, preguntar de cuál se trata es la respuesta correcta.
  if (state.workItemId && isBroadQuestion(ctx.question)) {
    const missing = uncheckedSources(state.messages, !!ctx.openCode);
    if (missing.length) return QA_AGENT_PROMPTS.CHECK_SOURCES(missing);
  }
  return null;
}

/** Fuentes que sostienen una conclusión de calidad y herramientas que las consultan. */
const BROAD_SOURCES: { label: string; needsCode?: boolean; used: (tool: string) => boolean }[] = [
  {
    label: 'la HU y sus bugs en Azure (get_work_item, query_work_items)',
    used: (t) => /^(get_work_item|query_work_items|search_work_items|azure_api_get)$/.test(t),
  },
  {
    label: 'los planes de la app y sus casos (search_plans, read_plan_scenarios)',
    used: (t) => /^(search_plans|get_plan|read_plan_scenarios)$/.test(t),
  },
  { label: 'las ejecuciones (list_test_runs)', used: (t) => /^(list_test_runs|read_test_run)$/.test(t) },
  { label: 'los cambios de código (hu_changes)', needsCode: true, used: isCodeTool },
];

/** Fuentes que no se han consultado en este turno; vacío si ya se pidió consultarlas. */
export function uncheckedSources(messages: readonly BaseLike[], hasCode: boolean): string[] {
  if (messages.some((m) => String(m.content ?? '').startsWith(QA_AGENT_PROMPTS.CHECK_SOURCES_MARK))) return [];
  const called = messages.flatMap((m) => (m.tool_calls ?? []).map((c) => c.name ?? ''));
  return BROAD_SOURCES.filter((s) => (!s.needsCode || hasCode) && !called.some(s.used)).map((s) => s.label);
}

/** Herramientas que no consultan nada afuera: no cuentan como dato fresco. */
const LOCAL_TOOLS = new Set(['answer', 'plan', 'remember', 'switch_domains', 'get_automation_draft']);
// Sin \b final: en JS \b no reconoce las vocales con tilde como letras.
const STATUS_QUESTION = /\b(estado|status|resultado|terminó|termino|cómo va|como va|revisa|consulta|pasó|falló)/i;
const STATUS_TARGET = /\b(build|release|estabilizaci[oó]n|pipeline|suite|despliegue)/i;
const STATUS_CLAIM =
  /\b(succeeded|partiallySucceeded|failed|rejected|canceled|inProgress|en curso|pasó|falló|fallaron|sin fallos|terminó)/i;

/**
 * Builds, releases y pipelines cambian solos: si el usuario pide su estado y el modelo responde con un
 * estado sin haber consultado nada en este turno, lo está diciendo de memoria (o inventando). Se le
 * devuelve una vez para que llame a la herramienta.
 */
export function needsFreshStatus(question: string, answer: string, messages: readonly BaseLike[]): boolean {
  if (!STATUS_QUESTION.test(question) || !STATUS_TARGET.test(question) || !STATUS_CLAIM.test(answer)) return false;
  return !messages.some((m) => {
    if (m.content === QA_AGENT_PROMPTS.FRESH_STATUS) return true;
    return (m.tool_calls ?? []).some((c) => !LOCAL_TOOLS.has(c.name ?? ''));
  });
}

/** Datos que un modelo no puede saber sin haberlos leído: fechas, correos e ids largos. */
const CHECKABLE_FACT = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b|[\w.+-]+@[\w-]+\.[\w.]+\w|\b\d{6,}\b/g;
/** Va como ejemplo: "por ejemplo, 8104789" o dentro de una pregunta de muestra («¿qué cambió en la HU 1234567?»). */
const EXAMPLE_BEFORE = /(ejemplo|p\. ?ej\.?|como)[^.\n]{0,25}$|[«"“]¿[^»"”\n]*$/i;
/** 123456, 1234567…: nadie los presenta como un id real. */
const isPlaceholder = (fact: string) => '1234567890'.startsWith(fact);

/**
 * En una pregunta de seguimiento algunos modelos responden sin consultar e inventan quién, cuándo o qué id.
 * Devuelve los datos de la respuesta que no aparecen en la conversación; vacío si ya consultó o ya se le avisó.
 */
export function unsupportedFacts(answer: string, messages: readonly BaseLike[]): string[] {
  const texts = messages.map((m) => String(m.content ?? ''));
  if (texts.some((text) => text.startsWith(QA_AGENT_PROMPTS.UNSUPPORTED_FACTS_MARK))) return [];
  if (messages.some((m) => (m.tool_calls ?? []).some((c) => !LOCAL_TOOLS.has(c.name ?? '')))) return [];
  // La fecha de hoy sí la conoce: viene en sus instrucciones.
  const known = `${localDate(new Date())}\n${texts.join('\n')}`.toLowerCase();
  const facts = Array.from(answer.matchAll(CHECKABLE_FACT))
    .filter((match) => !EXAMPLE_BEFORE.test(answer.slice(0, match.index)))
    .map(([fact]) => fact)
    .filter((fact) => !isPlaceholder(fact) && !known.includes(fact.toLowerCase()));
  return Array.from(new Set(facts)).slice(0, 5);
}

/**
 * Tras el aviso de FRESH_STATUS el modelo a veces repite el estado inventado (lo arrastra el historial):
 * el siguiente paso se obliga a llamar a la herramienta de estado que corresponde a la pregunta.
 */
export function freshStatusTool(question: string, available: readonly string[]): string | undefined {
  const wanted = [
    /estabilizaci|release|suite/i.test(question) ? 'stabilization_status' : '',
    /\bbuild/i.test(question) ? 'automation_build_status' : '',
    /pipeline|despliegue|release/i.test(question) ? 'inspect_pipeline' : '',
  ];
  return wanted.find((name) => name && available.includes(name));
}

type BaseLike = { content?: unknown; tool_calls?: { name?: string }[] };

function listOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).map((item) => String(item).trim()).filter(Boolean);
}

/** La HU no tiene código vinculado: lo dice y ofrece el camino por nombre de repo. */
function noChanges(huId: number | undefined): string {
  return `La HU ${huId ?? ''} no tiene PRs, commits ni ramas con su id. Si sabes en qué repo está el tema, ábrelo con open_repo (rama principal) y aclara que no son los cambios de la HU.`;
}

/**
 * Lecturas de código: se abre una sola vez por pregunta el repo nombrado (open_repo o mencionado en el
 * pedido) o, si no hay, el código de la HU activa.
 */
async function runCodeTool(name: string, args: Record<string, unknown>, call: CallScope): Promise<CallOutcome> {
  const { state, ctx } = call;
  if (!ctx.openCode) return { result: QA_AGENT_PROMPTS.NO_CODE };
  if (state.overBudget) return { result: 'Presupuesto agotado. Llama a answer ahora.' };
  try {
    if (name === HU_CHANGES) return await listHuChanges(args, call);
    if (name === OPEN_REPO) return await openRepo(String(args['repo'] ?? '').trim(), call);
    if (name === REPO_COMMITS) return await listRepoCommits(args, call);
    return await readCode(name, args, call);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'error';
    if (/no tiene PRs\/commits vinculados/i.test(message))
      return { result: noChanges(Number(args['work_item_id']) || state.workItemId) };
    return { result: `No se pudo ejecutar ${name}: ${message}.` };
  }
}

/** Abre (o reutiliza) el código de una HU o de un repo. */
function codeAccess(scope: number | string, { state, ctx, emit }: CallScope): Promise<HuCodeAccess> {
  state.stats.toolCalls++;
  const open = ctx.code.get(scope);
  if (open) return open;
  emit({
    type: 'progress',
    message:
      typeof scope === 'number'
        ? `Abriendo el código de la HU ${scope}…`
        : scope === ALL_REPOS
          ? 'Buscando en los repos del aplicativo…'
          : `Abriendo el repo ${scope}…`,
  });
  const access = ctx.openCode!(scope);
  ctx.code.set(scope, access);
  access.catch(() => ctx.code.delete(scope));
  return access;
}

/** Lo que cambió la HU. Desde aquí se lee su versión del código, no un repo abierto antes por nombre. */
async function listHuChanges(args: Record<string, unknown>, call: CallScope): Promise<CallOutcome> {
  const huId = Number(args['work_item_id']) || call.state.workItemId;
  if (!huId) return { result: 'Falta el id de la HU: pídelo o pásalo en work_item_id.' };
  const text = (key: string) => (args[key] ? String(args[key]) : undefined);
  const access = await codeAccess(huId, call);
  const summary = access.changes?.({ repo: text('repo'), contains: text('contains') });
  return {
    result: summary ?? noChanges(huId),
    update: { codeRepo: undefined, workItemId: huId },
    sources: summary ? [`Cambios de la HU ${huId}`] : [],
  };
}

async function openRepo(repo: string, call: CallScope): Promise<CallOutcome> {
  if (!repo) return { result: QA_AGENT_PROMPTS.NO_CODE };
  const { label } = await codeAccess(repo, call);
  const huId = call.state.workItemId;
  const branchNote = huId ? ` Lees su rama principal: para la versión de la HU ${huId} usa hu_changes.` : '';
  return {
    result: `Repo abierto: ${label}. Usa search_code, list_files y read_files sobre él; search_app busca en todos los repos del aplicativo.${branchNote}`,
    update: { codeRepo: repo },
    sources: [label],
  };
}

async function listRepoCommits(args: Record<string, unknown>, call: CallScope): Promise<CallOutcome> {
  const repo = String(args['repo'] ?? call.state.codeRepo ?? '').trim();
  if (!repo) return { result: 'Falta el nombre del repo: pídelo o pásalo en repo.' };
  const access = await codeAccess(repo, call);
  const result = (await access.commits?.(args['branch'] ? String(args['branch']) : undefined)) ?? 'Sin historial.';
  return { result, update: { codeRepo: repo }, sources: [access.label] };
}

/**
 * Dónde leer: el repo abierto o la HU activa. Buscar en todo el aplicativo no necesita ninguno de los dos, y lo
 * que esa búsqueda muestra (REPO:/ruta) se puede leer sin abrir ese repo.
 */
function codeScope(
  name: string,
  args: Record<string, unknown>,
  { state: { codeRepo, workItemId }, ctx: { code } }: CallScope,
): number | string | undefined {
  if (codeRepo) return codeRepo;
  if (name === 'search_app' && !(workItemId && code.has(workItemId))) return ALL_REPOS;
  const namesRepo = !!args['repo'] || /"[\w.-]{3,}:\//.test(JSON.stringify(args));
  return workItemId || (namesRepo && code.has(ALL_REPOS) ? ALL_REPOS : undefined);
}

async function readCode(name: string, args: Record<string, unknown>, call: CallScope): Promise<CallOutcome> {
  const scope = codeScope(name, args, call);
  if (!scope) return { result: QA_AGENT_PROMPTS.NO_CODE };
  const firstUse = !call.ctx.code.has(scope);
  const access = await codeAccess(scope, call);
  const result = await access.runTool(name, args);
  // Si el modelo lee sin haber listado los cambios, van con la primera lectura para que no busque a ciegas.
  const changes = firstUse ? access.changes?.({ maxFiles: 15 }) : undefined;
  return {
    result: changes ? `${changes}\n\nRESULTADO DE ${name}:\n${result}` : result,
    sources: codeSources(name, args),
  };
}
