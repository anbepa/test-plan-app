/**
 * Lecturas de Azure DevOps para el Agente de QA (work items y Test Plans).
 * Lógica pura: sin Supabase ni node-fetch (el `fetch` se inyecta), para probarla con `fetch` simulado.
 *
 * Seguridad: las URLs se arman aquí a partir de parámetros validados (ids numéricos, textos con
 * longitud y caracteres limitados). Nunca se reenvía una URL que venga del cliente o del modelo.
 */

import { runWiql, type WiqlResult } from './_devops-wiql';
import { NOT_HANDLED, routeExplore } from './_devops-explore';
import { routeGit } from './_devops-git';
import { NOT_AUTOMATION, routeAutomation } from './_devops-automation';

export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** Cuerpo como texto (logs de Release, que Azure devuelve en texto plano). */
  text?(): Promise<string>;
}

export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<FetchResponse>;

export interface DevopsEnv {
  organization: string;
  /** Proyecto por defecto (variable AZURE_DEVOPS_DEFAULT_PROJECT), si existe. */
  defaultProject?: string;
  authorization: string;
  fetch: Fetcher;
  /** Token de GitHub del repositorio de automatización (variable GITHUB_TOKEN), si existe. */
  githubToken?: string;
  /** Nombres (sin valores) de variables parecidas a un token de GitHub: diagnóstico. */
  githubEnvNames?: string[];
  githubTokenSource?: string;
  runtimeEnv?: string;
}

export interface DevopsRequest {
  method: string;
  segments: string[];
  query: Record<string, string | undefined>;
  /** Cuerpo JSON de POST / PATCH. */
  body?: unknown;
}

export class DevopsError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Estado HTTP que devolvió Azure (401/403 = PAT rechazado). */
    readonly azureStatus?: number,
  ) {
    super(message);
  }
}

const API_VERSION = '7.1';
const MAX_TEXT = 4_000;
export const MAX_ITEMS = 25;
const MAX_SUITES = 30;
export const WORK_ITEM_FIELDS = [
  'System.Id',
  'System.Title',
  'System.WorkItemType',
  'System.State',
  'System.AssignedTo',
  'System.IterationPath',
];

/** Enruta `devops/<recurso>/<id?>/<acción?>` al handler que corresponde. */
export async function routeDevops(req: DevopsRequest, env: DevopsEnv): Promise<unknown> {
  const automation = await routeAutomation(req, env);
  if (automation !== NOT_AUTOMATION) return automation;
  const explored = await routeExplore(req, env);
  if (explored !== NOT_HANDLED) return explored;
  if (req.method === 'POST' || req.method === 'PATCH') return routeWrite(req, env);
  if (req.method !== 'GET') throw new DevopsError(405, 'Método no permitido.');
  const [resource, rawId, ...rest] = req.segments;
  if (rest.length) throw new DevopsError(404, 'Ruta no encontrada.');
  if (resource === 'work-items') {
    return rawId ? getWorkItem(env, parseId(rawId)) : searchWorkItems(env, req.query);
  }
  if (resource === 'test-plans') {
    if (!rawId) return searchTestPlans(env, req.query);
    const id = parseId(rawId);
    return findInProjects(env, req.query['project'], (project) =>
      getTestPlan(env, project, id, req.query['includeCases'] !== 'false'),
    );
  }
  throw new DevopsError(404, 'Ruta no encontrada.');
}

// ─── Validación ─────────────────────────────────────────────────────────────

export function parseId(raw: string | undefined): number {
  if (!raw || !/^\d{1,10}$/.test(raw)) throw new DevopsError(400, 'El id debe ser numérico.');
  return Number(raw);
}

/** Texto libre seguro: sin caracteres de control, con longitud máxima. */
export function safeText(raw: string | undefined, max = 200): string | undefined {
  if (raw === undefined) return undefined;
  const value = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (value.length > max) throw new DevopsError(400, `El texto supera ${max} caracteres.`);
  return value || undefined;
}

function safeTop(raw: string | undefined): number {
  const top = Number(raw);
  return Number.isInteger(top) && top > 0 ? Math.min(top, MAX_ITEMS) : 15;
}

const PROJECT_NAME = /^[\p{L}\p{N}_ .\-()]{1,64}$/u;

/** El proyecto pedido (o el predeterminado) o, si no hay, todos los de la organización. */
async function projectCandidates(env: DevopsEnv, raw: string | undefined): Promise<string[]> {
  const requested = safeText(raw, 64) || env.defaultProject;
  if (requested) {
    if (!PROJECT_NAME.test(requested)) throw new DevopsError(400, 'Nombre de proyecto no válido.');
    return [requested];
  }
  const data = (await azure(env, `${orgUrl(env)}/_apis/projects?$top=50`)) as { value?: { name: string }[] };
  return (data.value ?? []).map((p) => p.name);
}

const projectRequired = (names: string[]) =>
  new DevopsError(400, `Indica el proyecto de Azure DevOps (project). Disponibles: ${names.slice(0, 20).join(', ')}`);

export async function resolveProject(env: DevopsEnv, raw: string | undefined): Promise<string> {
  const names = await projectCandidates(env, raw);
  if (names.length === 1) return names[0];
  throw projectRequired(names);
}

/** Id del dueño del PAT, para pedir «lo mío» en las API que no aceptan @Me. */
export async function currentUserId(env: DevopsEnv): Promise<string> {
  const data = (await azure(env, `${orgUrl(env)}/_apis/connectionData?api-version=7.1-preview.1`)) as {
    authenticatedUser?: { id?: string };
  };
  const id = data.authenticatedUser?.id ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DevopsError(502, 'Azure DevOps no dijo de quién es el PAT.');
  return id;
}

/** Fecha desde la que se listan ejecuciones (`days` días atrás), o nada si no la piden. */
export function sinceDays(raw: string | undefined): string | undefined {
  const days = Math.min(Math.floor(Number(raw) || 0), 365);
  return days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : undefined;
}

const MAX_PROJECT_SCAN = 8;

/**
 * Lee algo que solo se conoce por su id (un pipeline, una ejecución). Sin proyecto indicado busca en
 * todos a la vez y devuelve el que lo tiene; si ninguno, la lista vacía con los proyectos revisados.
 */
export async function findInProjects<T extends { project: string }>(
  env: DevopsEnv,
  raw: string | undefined,
  read: (project: string) => Promise<T>,
  found: (result: T) => boolean = () => true,
): Promise<T> {
  const answers = await readProjects(env, raw, read);
  const hit = answers.found.find(found);
  if (hit) return hit;
  if (answers.error) throw answers.error;
  return { ...answers.found[0], project: answers.names.join(', ') };
}

/** Lo mismo en el proyecto indicado o en todos (listas sin un pipeline concreto). Falla solo si ninguno responde. */
export async function inEveryProject<T>(
  env: DevopsEnv,
  raw: string | undefined,
  read: (project: string) => Promise<T>,
): Promise<{ names: string[]; found: T[]; unavailable: string[] }> {
  const { names, found, error, unavailable } = await readProjects(env, raw, read);
  if (!found.length && error) throw error;
  return { names, found, unavailable };
}

/** Lee lo mismo en el proyecto indicado o en todos a la vez; `error` es el fallo que vale la pena contar. */
async function readProjects<T>(env: DevopsEnv, raw: string | undefined, read: (project: string) => Promise<T>) {
  const names = await projectCandidates(env, raw);
  if (!names.length || names.length > MAX_PROJECT_SCAN) throw projectRequired(names);
  const results = await Promise.allSettled(names.map(read));
  const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as { status?: number }] : []));
  return {
    names,
    found: results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])),
    // Un 404 solo dice que no está en ese proyecto; cualquier otro fallo sí hay que contarlo.
    error: errors.find((e) => e.status !== 404) ?? errors[0],
    // Los que no contestaron: sin decirlo, una lista a medias parece completa.
    unavailable: names.filter((_, i) => {
      const result = results[i];
      return result.status === 'rejected' && (result.reason as { status?: number }).status !== 404;
    }),
  };
}

// ─── Work items ─────────────────────────────────────────────────────────────

/** WIQL con valores escapados (comilla simple duplicada). */
export function buildWiql(query: DevopsRequest['query']): string {
  const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
  const filters: string[] = [];
  const text = safeText(query['text']);
  const type = safeText(query['type'], 60);
  const state = safeText(query['state'], 60);
  const iteration = safeText(query['iteration']);
  const area = safeText(query['area']);
  const assignedTo = safeText(query['assignedTo'], 120);
  if (text)
    filters.push(/^\d{1,10}$/.test(text) ? `[System.Id] = ${text}` : `[System.Title] CONTAINS WORDS ${quote(text)}`);
  if (type) filters.push(`[System.WorkItemType] = ${quote(type)}`);
  if (state) filters.push(`[System.State] = ${quote(state)}`);
  // Las macros de WIQL van sin comillas; lo demás es texto.
  if (iteration) {
    const isMacro = /^@CurrentIteration(\s*[+-]\s*\d{1,3})?$/i.test(iteration);
    filters.push(`[System.IterationPath] UNDER ${isMacro ? iteration : quote(iteration)}`);
  }
  if (area) filters.push(`[System.AreaPath] UNDER ${quote(area)}`);
  if (assignedTo) {
    filters.push(`[System.AssignedTo] ${/^@me$/i.test(assignedTo) ? '= @Me' : `CONTAINS ${quote(assignedTo)}`}`);
  }
  if (!filters.length)
    throw new DevopsError(400, 'Indica al menos un filtro (texto, tipo, estado, iteración, área o asignado).');
  return `SELECT [System.Id] FROM WorkItems WHERE ${filters.join(' AND ')} ORDER BY [System.ChangedDate] DESC`;
}

async function searchWorkItems(env: DevopsEnv, query: DevopsRequest['query']): Promise<WiqlResult> {
  return runWiql(env, buildWiql(query), safeTop(query['top']));
}

export interface AzureWorkItem {
  id: number;
  fields?: Record<string, unknown>;
  relations?: { rel?: string; url?: string; attributes?: { name?: string; comment?: string } }[];
  _links?: { html?: { href?: string } };
}

export function toSummary(w: AzureWorkItem) {
  const f = w.fields ?? {};
  return {
    id: w.id,
    title: String(f['System.Title'] ?? ''),
    type: String(f['System.WorkItemType'] ?? ''),
    state: String(f['System.State'] ?? ''),
    assignedTo: identityName(f['System.AssignedTo']),
    iteration: String(f['System.IterationPath'] ?? '') || undefined,
  };
}

async function getWorkItem(env: DevopsEnv, id: number) {
  const w = (await azure(env, `${orgUrl(env)}/_apis/wit/workitems/${id}?$expand=relations`)) as AzureWorkItem;
  const f = w.fields ?? {};
  const relations = (w.relations ?? []).slice(0, 50);
  const linked = await linkedWorkItems(env, relations);
  const text = (field: string) => String(f[field] ?? '') || undefined;
  return {
    ...toSummary(w),
    areaPath: text('System.AreaPath'),
    tags: text('System.Tags'),
    priority: text('Microsoft.VSTS.Common.Priority'),
    createdBy: identityName(f['System.CreatedBy']),
    createdAt: text('System.CreatedDate'),
    changedAt: text('System.ChangedDate'),
    stateChangedAt: text('Microsoft.VSTS.Common.StateChangeDate'),
    closedAt: text('Microsoft.VSTS.Common.ClosedDate'),
    description: htmlToText(f['System.Description']),
    acceptanceCriteria: htmlToText(f['Microsoft.VSTS.Common.AcceptanceCriteria']),
    relations: relations.map((r) => {
      const item = linked.get(linkedId(r));
      return {
        rel: relationLabel(r.rel ?? ''),
        url: r.url ?? '',
        ...(r.attributes?.name || r.attributes?.comment ? { name: r.attributes?.name || r.attributes?.comment } : {}),
        ...(item ? { item } : {}),
      };
    }),
    url: w._links?.html?.href,
  };
}

type AzureRelation = NonNullable<AzureWorkItem['relations']>[number];

/** Id del work item al que apunta la relación (0 si es un link, un adjunto o un PR). */
function linkedId(relation: AzureRelation): number {
  return Number(/\/_apis\/wit\/workItems\/(\d{1,10})$/i.exec(relation.url ?? '')?.[1] ?? 0);
}

/** Tipo, título y estado de los work items relacionados: sin eso no se sabe cuál es un bug. */
async function linkedWorkItems(env: DevopsEnv, relations: readonly AzureRelation[]) {
  const ids = [...new Set(relations.map(linkedId).filter(Boolean))];
  if (!ids.length) return new Map<number, ReturnType<typeof toSummary>>();
  const fields = 'System.Title,System.WorkItemType,System.State,System.AssignedTo';
  const url = `${orgUrl(env)}/_apis/wit/workitems?ids=${ids.join(',')}&fields=${fields}&errorPolicy=omit`;
  // Son un complemento: si no se pueden leer, el work item se muestra igual.
  const data = (await azure(env, url).catch(() => ({}))) as { value?: (AzureWorkItem | null)[] };
  const items = (data.value ?? []).filter((w): w is AzureWorkItem => !!w);
  return new Map(items.map((w) => [w.id, toSummary(w)]));
}

function relationLabel(rel: string): string {
  const known: Record<string, string> = {
    Hyperlink: 'Link',
    AttachedFile: 'Adjunto',
    ArtifactLink: 'Artefacto (PR/commit/build)',
    'System.LinkTypes.Hierarchy-Forward': 'Hijo',
    'System.LinkTypes.Hierarchy-Reverse': 'Padre',
    'System.LinkTypes.Related': 'Relacionado',
    'Microsoft.VSTS.Common.TestedBy-Forward': 'Probado por',
  };
  return known[rel] ?? rel;
}

// ─── Test Plans ─────────────────────────────────────────────────────────────

interface AzurePlan {
  id: number;
  name: string;
  state?: string;
  iteration?: string;
  areaPath?: string;
  owner?: { displayName?: string };
}

function toPlan(p: AzurePlan) {
  return {
    id: p.id,
    name: p.name,
    state: p.state,
    iteration: p.iteration,
    areaPath: p.areaPath,
    owner: p.owner?.displayName,
  };
}

/** Sin proyecto indicado busca en todos: quien pregunta no suele saber en cuál está el plan. */
async function searchTestPlans(env: DevopsEnv, query: DevopsRequest['query']) {
  const name = safeText(query['name'])?.toLowerCase();
  const answers = await readProjects(env, query['project'], async (project) => {
    const data = (await azure(env, `${projectUrl(env, project)}/_apis/testplan/plans`)) as { value?: AzurePlan[] };
    const plans = (data.value ?? []).filter((p) => !name || p.name.toLowerCase().includes(name));
    return plans.map((p) => ({ ...toPlan(p), project }));
  });
  const plans = answers.found.flat();
  if (!plans.length && answers.error) throw answers.error;
  return { plans: plans.slice(0, safeTop(query['top'])) };
}

async function getTestPlan(env: DevopsEnv, project: string, id: number, includeCases: boolean) {
  const base = `${projectUrl(env, project)}/_apis/testplan/Plans/${id}`;
  const plan = (await azure(env, base)) as AzurePlan;
  const suitesData = (await azure(env, `${base}/suites`)) as {
    value?: { id: number; name: string; parentSuite?: { id: number } }[];
  };
  const suites = (suitesData.value ?? []).slice(0, MAX_SUITES);
  const withCases = await Promise.all(
    suites.map(async (s) => ({
      id: s.id,
      name: s.name,
      parentId: s.parentSuite?.id,
      testCases: includeCases ? await suiteCases(env, base, s.id) : [],
    })),
  );
  return { ...toPlan(plan), project, suites: withCases };
}

async function suiteCases(env: DevopsEnv, planUrl: string, suiteId: number) {
  const data = (await azure(env, `${planUrl}/Suites/${suiteId}/TestCase`)) as {
    value?: { workItem?: { id: number; name?: string } }[];
  };
  return (data.value ?? [])
    .filter((c) => c.workItem?.id)
    .slice(0, 100)
    .map((c) => ({ id: c.workItem!.id, title: c.workItem!.name ?? '' }));
}

// ─── Escrituras (Fase 3) ────────────────────────────────────────────────────
//
// Solo llegan aquí después de que el usuario aprobó la acción en el chat. Aun así, el backend
// valida todo de nuevo: ids numéricos, textos acotados, enlaces https y una lista blanca de campos.

/** Campos de un work item que se pueden cambiar desde el agente. */
export const WRITABLE_FIELDS = new Set([
  'System.Title',
  'System.State',
  'System.Tags',
  'System.AssignedTo',
  'System.IterationPath',
  'System.History',
  'Microsoft.VSTS.Common.Priority',
]);

async function routeWrite(req: DevopsRequest, env: DevopsEnv): Promise<unknown> {
  const [resource, rawId, action, ...rest] = req.segments;
  if (rest.length) throw new DevopsError(404, 'Ruta no encontrada.');
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  if (resource === 'test-plans' && req.method === 'POST') {
    const project = await resolveProject(env, bodyText(body, 'project', 64));
    if (!rawId && !action) return createTestPlan(env, project, body);
    if (rawId && action === 'suites') return createTestSuite(env, project, parseId(rawId), body);
  }
  if (resource === 'work-items' && rawId) {
    const id = parseId(rawId);
    if (action === 'links' && req.method === 'POST') return addHyperlink(env, id, body);
    if (action === 'fields' && req.method === 'PATCH') return updateFields(env, id, body);
    if (action === 'attachments' && req.method === 'POST') return attachFile(env, id, body);
  }
  if (resource === 'git' && rawId && req.method === 'POST') return routeGit(env, rawId, action, body);
  // Recurso conocido sin esa escritura: método no permitido. Recurso desconocido: no existe.
  if (resource === 'work-items' || resource === 'test-plans' || resource === 'git')
    throw new DevopsError(405, 'Método no permitido.');
  throw new DevopsError(404, 'Ruta no encontrada.');
}

function bodyText(body: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = body[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new DevopsError(400, `${key} debe ser texto.`);
  return safeText(value, max);
}

function requiredText(body: Record<string, unknown>, key: string, max: number): string {
  const value = bodyText(body, key, max);
  if (!value) throw new DevopsError(400, `Falta ${key}.`);
  return value;
}

async function createTestPlan(env: DevopsEnv, project: string, body: Record<string, unknown>) {
  const payload = {
    name: requiredText(body, 'name', 256),
    ...(bodyText(body, 'areaPath', 256) ? { areaPath: bodyText(body, 'areaPath', 256) } : {}),
    ...(bodyText(body, 'iteration', 256) ? { iteration: bodyText(body, 'iteration', 256) } : {}),
  };
  const plan = (await azure(env, `${projectUrl(env, project)}/_apis/testplan/plans`, 'POST', payload)) as AzurePlan & {
    rootSuite?: { id: number };
    _links?: { web?: { href?: string } };
  };
  return { id: plan.id, name: plan.name, rootSuiteId: plan.rootSuite?.id, url: plan._links?.web?.href };
}

async function createTestSuite(env: DevopsEnv, project: string, planId: number, body: Record<string, unknown>) {
  const base = `${projectUrl(env, project)}/_apis/testplan/Plans/${planId}`;
  let parentId = body['parentSuiteId'] === undefined ? undefined : parseId(String(body['parentSuiteId']));
  if (!parentId) {
    const plan = (await azure(env, base)) as { rootSuite?: { id: number } };
    parentId = plan.rootSuite?.id;
    if (!parentId) throw new DevopsError(400, 'El Test Plan no tiene suite raíz.');
  }
  const suite = (await azure(env, `${base}/suites`, 'POST', {
    suiteType: 'staticTestSuite',
    name: requiredText(body, 'name', 256),
    parentSuite: { id: parentId },
  })) as { id: number; name: string };
  return { id: suite.id, name: suite.name };
}

async function addHyperlink(env: DevopsEnv, id: number, body: Record<string, unknown>) {
  const url = requiredText(body, 'url', 2048);
  if (!/^https:\/\/[^\s]+$/i.test(url)) throw new DevopsError(400, 'El enlace debe ser https.');
  const comment = bodyText(body, 'comment', 500);
  await patchWorkItem(env, id, [
    {
      op: 'add',
      path: '/relations/-',
      value: { rel: 'Hyperlink', url, ...(comment ? { attributes: { comment } } : {}) },
    },
  ]);
  return { workItemId: id };
}

/** Tamaño máximo de un adjunto desde el chat (el cuerpo de una función de Vercel no pasa de ~4,5 MB). */
export const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const SAFE_FILE_NAME = /^[\p{L}\p{N}_ .()\-]{1,120}\.[A-Za-z0-9]{1,8}$/u;

/** base64 → bytes sin depender de Buffer (atob existe en Node 18+ y en el navegador). */
function decodeBase64(base64: string): Uint8Array {
  try {
    return Uint8Array.from(atob(base64.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  } catch {
    throw new DevopsError(400, 'El contenido del archivo no es base64 válido.');
  }
}

/** Sube un archivo a Azure (attachments) y lo adjunta al work item (relación AttachedFile). */
async function attachFile(env: DevopsEnv, id: number, body: Record<string, unknown>) {
  const fileName = requiredText(body, 'fileName', 130);
  if (!SAFE_FILE_NAME.test(fileName)) throw new DevopsError(400, 'Nombre de archivo no válido.');
  const base64 = typeof body['base64'] === 'string' ? body['base64'] : '';
  if (!base64 || !/^[A-Za-z0-9+/=\s]+$/.test(base64)) throw new DevopsError(400, 'Falta el contenido del archivo.');
  const bytes = decodeBase64(base64);
  if (!bytes.length) throw new DevopsError(400, 'El archivo está vacío.');
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new DevopsError(413, 'El archivo supera 3 MB.');
  const comment = bodyText(body, 'comment', 500);
  const upload = await env.fetch(
    `${orgUrl(env)}/_apis/wit/attachments?fileName=${encodeURIComponent(fileName)}&uploadType=Simple&api-version=${API_VERSION}`,
    {
      method: 'POST',
      headers: {
        Authorization: env.authorization,
        Accept: 'application/json',
        'Content-Type': 'application/octet-stream',
      },
      body: bytes as unknown as string,
    },
  );
  if (upload.status === 401 || upload.status === 403)
    throw new DevopsError(424, 'Azure DevOps rechazó el PAT.', upload.status);
  if (!upload.ok) throw new DevopsError(502, 'Azure DevOps no aceptó el archivo.');
  const { url } = (await upload.json()) as { url?: string };
  if (!url) throw new DevopsError(502, 'Azure DevOps no devolvió la URL del adjunto.');
  await patchWorkItem(env, id, [
    {
      op: 'add',
      path: '/relations/-',
      value: { rel: 'AttachedFile', url, ...(comment ? { attributes: { comment } } : {}) },
    },
  ]);
  return { workItemId: id, url };
}

async function updateFields(env: DevopsEnv, id: number, body: Record<string, unknown>) {
  const fields = (body['fields'] && typeof body['fields'] === 'object' ? body['fields'] : {}) as Record<
    string,
    unknown
  >;
  const entries = Object.entries(fields);
  if (!entries.length) throw new DevopsError(400, 'Indica al menos un campo.');
  const ops = entries.map(([field, value]) => {
    if (!WRITABLE_FIELDS.has(field)) throw new DevopsError(400, `No se permite cambiar ${field}.`);
    if (typeof value !== 'string') throw new DevopsError(400, `${field} debe ser texto.`);
    return { op: 'add', path: `/fields/${field}`, value: safeText(value, MAX_TEXT) ?? '' };
  });
  await patchWorkItem(env, id, ops);
  return { workItemId: id, updated: entries.map(([field]) => field) };
}

function patchWorkItem(env: DevopsEnv, id: number, ops: unknown[]): Promise<unknown> {
  return azure(env, `${orgUrl(env)}/_apis/wit/workitems/${id}`, 'PATCH', ops, 'application/json-patch+json');
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

export function orgUrl(env: DevopsEnv): string {
  return `https://dev.azure.com/${encodeURIComponent(env.organization)}`;
}

function projectUrl(env: DevopsEnv, project: string): string {
  return `${orgUrl(env)}/${encodeURIComponent(project)}`;
}

/** Espera máxima de una lectura; si Azure no contesta o falla, se repite una vez. */
const READ_TIMEOUT_MS = 20_000;
/** Una lectura simple sin respuesta en este tiempo suele estar colgada: se pide otra vez sin esperar más. */
const BACKUP_READ_MS = 5_000;

export async function azure(
  env: DevopsEnv,
  url: string,
  method = 'GET',
  body?: unknown,
  contentType = 'application/json',
): Promise<unknown> {
  const withVersion = (version: string) => `${url}${url.includes('?') ? '&' : '?'}api-version=${version}`;
  const ownVersion = /[?&]api-version=/.test(url);
  // WIQL es una consulta aunque vaya por POST: se puede repetir sin riesgo.
  const isRead = method === 'GET' || /\/_apis\/wit\/wiql(\?|$)/.test(url);
  const send = (full: string) => request(env, full, { method, body, contentType, isRead });
  let response = await send(ownVersion ? url : withVersion(API_VERSION));
  if (response.ok) return bodyOf(response);
  if (response.status === 401 || response.status === 403) {
    throw new DevopsError(424, 'Azure DevOps rechazó el PAT.', response.status);
  }
  if (response.status === 404) throw new DevopsError(404, 'No existe en Azure DevOps o no tienes acceso.');
  if (response.status === 400) {
    const detail = await azureMessage(response);
    // Algunas API (p. ej. comentarios) solo existen en versión preliminar.
    if (isRead && !ownVersion && /-preview/.test(detail)) {
      response = await send(withVersion(`${API_VERSION}-preview`));
      if (response.ok) return bodyOf(response);
    }
    throw new DevopsError(400, `Azure DevOps rechazó el pedido${detail ? `: ${detail}` : ' (revisa los datos).'}`);
  }
  throw new DevopsError(502, 'No fue posible consultar Azure DevOps en este momento.');
}

/** Cuerpo de una respuesta correcta. Sin contenido (204: p. ej. los pasos de una ejecución que no arrancó) es {}. */
async function bodyOf(response: FetchResponse): Promise<unknown> {
  if (response.status === 204) return {};
  // Con un PAT vencido Azure responde 203 con la página de inicio de sesión.
  if (response.status === 203) throw new DevopsError(424, 'Azure DevOps rechazó el PAT.', response.status);
  try {
    return await response.json();
  } catch {
    throw new DevopsError(502, 'Azure DevOps respondió algo que no son datos (JSON) en esa ruta.');
  }
}

interface AzureCall {
  method: string;
  body?: unknown;
  contentType: string;
  isRead: boolean;
}

async function request(env: DevopsEnv, url: string, call: AzureCall): Promise<FetchResponse> {
  const once = () =>
    env.fetch(url, {
      method: call.method,
      headers: {
        Authorization: env.authorization,
        Accept: 'application/json',
        ...(call.body ? { 'Content-Type': call.contentType } : {}),
      },
      ...(call.body ? { body: JSON.stringify(call.body) } : {}),
      ...(call.isRead ? { signal: AbortSignal.timeout(READ_TIMEOUT_MS) } : {}),
    });
  if (!call.isRead) return once();
  try {
    // Una consulta WIQL puede tardar de verdad: duplicarla solo cargaría más a Azure.
    return await readTwice(once, call.method === 'GET' ? BACKUP_READ_MS : undefined);
  } catch {
    throw new DevopsError(504, 'Azure DevOps no respondió a tiempo. Intenta de nuevo en un momento.');
  }
}

/** Hasta dos intentos de la misma lectura: el segundo sale si el primero falla o si tarda más de `waitMs`. */
export function readTwice(once: () => Promise<FetchResponse>, waitMs?: number): Promise<FetchResponse> {
  return new Promise((resolve, reject) => {
    let sent = 0;
    let open = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = () => {
      if (sent === 2) return;
      sent++;
      open++;
      once().then(
        (response) => done(response, undefined),
        (error: unknown) => done(undefined, error),
      );
    };
    const done = (response: FetchResponse | undefined, error: unknown) => {
      open--;
      if (response && response.status < 500) {
        clearTimeout(timer);
        resolve(response);
      } else if (sent < 2) {
        send();
      } else if (!open) {
        clearTimeout(timer);
        if (response) resolve(response);
        else reject(error);
      }
    };
    send();
    if (waitMs) timer = setTimeout(send, waitMs);
  });
}

/** Mensaje de error de Azure (recortado), si viene. */
async function azureMessage(response: FetchResponse): Promise<string> {
  try {
    const data = (await response.json()) as { message?: string } | null;
    return (data?.message || '').slice(0, 300);
  } catch {
    return '';
  }
}

// ─── Texto ──────────────────────────────────────────────────────────────────

function identityName(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  const v = value as { displayName?: string; uniqueName?: string };
  return v.displayName || v.uniqueName;
}

/** HTML de Azure a texto plano (sin etiquetas), recortado. */
export function htmlToText(value: unknown): string {
  const text = String(value ?? '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…[recortado]` : text;
}
