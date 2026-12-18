/**
 * Lecturas de Azure DevOps para el Agente de QA (work items y Test Plans).
 * Lógica pura: sin Supabase ni node-fetch (el `fetch` se inyecta), para probarla con `fetch` simulado.
 *
 * Seguridad: las URLs se arman aquí a partir de parámetros validados (ids numéricos, textos con
 * longitud y caracteres limitados). Nunca se reenvía una URL que venga del cliente o del modelo.
 */

export interface FetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<FetchResponse>;

export interface DevopsEnv {
  organization: string;
  /** Proyecto por defecto (variable AZURE_DEVOPS_DEFAULT_PROJECT), si existe. */
  defaultProject?: string;
  authorization: string;
  fetch: Fetcher;
}

export interface DevopsRequest {
  method: string;
  segments: string[];
  query: Record<string, string | undefined>;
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
const MAX_ITEMS = 25;
const MAX_SUITES = 30;
const WORK_ITEM_FIELDS = [
  'System.Id',
  'System.Title',
  'System.WorkItemType',
  'System.State',
  'System.AssignedTo',
  'System.IterationPath',
];

/** Enruta `devops/<recurso>/<id?>` al handler que corresponde. */
export async function routeDevops(req: DevopsRequest, env: DevopsEnv): Promise<unknown> {
  if (req.method !== 'GET') throw new DevopsError(405, 'Método no permitido.');
  const [resource, rawId, ...rest] = req.segments;
  if (rest.length) throw new DevopsError(404, 'Ruta no encontrada.');
  if (resource === 'work-items') {
    return rawId ? getWorkItem(env, parseId(rawId)) : searchWorkItems(env, req.query);
  }
  if (resource === 'test-plans') {
    const project = await resolveProject(env, req.query['project']);
    return rawId
      ? getTestPlan(env, project, parseId(rawId), req.query['includeCases'] !== 'false')
      : searchTestPlans(env, project, req.query);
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

const PROJECT_NAME = /^[\w .\-()]{1,64}$/;

async function resolveProject(env: DevopsEnv, raw: string | undefined): Promise<string> {
  const requested = safeText(raw, 64) || env.defaultProject;
  if (requested) {
    if (!PROJECT_NAME.test(requested)) throw new DevopsError(400, 'Nombre de proyecto no válido.');
    return requested;
  }
  const data = (await azure(env, `${orgUrl(env)}/_apis/projects?$top=50`)) as { value?: { name: string }[] };
  const names = (data.value ?? []).map((p) => p.name);
  if (names.length === 1) return names[0];
  throw new DevopsError(
    400,
    `Indica el proyecto de Azure DevOps (project). Disponibles: ${names.slice(0, 20).join(', ')}`,
  );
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
  const assignedTo = safeText(query['assignedTo'], 120);
  if (text) filters.push(/^\d{1,10}$/.test(text) ? `[System.Id] = ${text}` : `[System.Title] CONTAINS ${quote(text)}`);
  if (type) filters.push(`[System.WorkItemType] = ${quote(type)}`);
  if (state) filters.push(`[System.State] = ${quote(state)}`);
  if (iteration) filters.push(`[System.IterationPath] UNDER ${quote(iteration)}`);
  if (assignedTo) filters.push(`[System.AssignedTo] CONTAINS ${quote(assignedTo)}`);
  if (!filters.length)
    throw new DevopsError(400, 'Indica al menos un filtro (texto, tipo, estado, iteración o asignado).');
  return `SELECT [System.Id] FROM WorkItems WHERE ${filters.join(' AND ')} ORDER BY [System.ChangedDate] DESC`;
}

async function searchWorkItems(env: DevopsEnv, query: DevopsRequest['query']): Promise<{ items: unknown[] }> {
  const top = safeTop(query['top']);
  const result = (await azure(env, `${orgUrl(env)}/_apis/wit/wiql?$top=${top}`, 'POST', {
    query: buildWiql(query),
  })) as { workItems?: { id: number }[] };
  const ids = (result.workItems ?? []).slice(0, top).map((w) => w.id);
  if (!ids.length) return { items: [] };
  const data = (await azure(
    env,
    `${orgUrl(env)}/_apis/wit/workitems?ids=${ids.join(',')}&fields=${WORK_ITEM_FIELDS.join(',')}`,
  )) as { value?: AzureWorkItem[] };
  return { items: (data.value ?? []).map(toSummary) };
}

interface AzureWorkItem {
  id: number;
  fields?: Record<string, unknown>;
  relations?: { rel?: string; url?: string; attributes?: { name?: string; comment?: string } }[];
  _links?: { html?: { href?: string } };
}

function toSummary(w: AzureWorkItem) {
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
  return {
    ...toSummary(w),
    areaPath: String(f['System.AreaPath'] ?? '') || undefined,
    description: htmlToText(f['System.Description']),
    acceptanceCriteria: htmlToText(f['Microsoft.VSTS.Common.AcceptanceCriteria']),
    relations: (w.relations ?? []).slice(0, 50).map((r) => ({
      rel: relationLabel(r.rel ?? ''),
      url: r.url ?? '',
      ...(r.attributes?.name || r.attributes?.comment ? { name: r.attributes?.name || r.attributes?.comment } : {}),
    })),
    url: w._links?.html?.href,
  };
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

async function searchTestPlans(env: DevopsEnv, project: string, query: DevopsRequest['query']) {
  const name = safeText(query['name'])?.toLowerCase();
  const data = (await azure(env, `${projectUrl(env, project)}/_apis/testplan/plans`)) as { value?: AzurePlan[] };
  const plans = (data.value ?? []).filter((p) => !name || p.name.toLowerCase().includes(name));
  return { plans: plans.slice(0, safeTop(query['top'])).map(toPlan) };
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
  return { ...toPlan(plan), suites: withCases };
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

// ─── HTTP ───────────────────────────────────────────────────────────────────

function orgUrl(env: DevopsEnv): string {
  return `https://dev.azure.com/${encodeURIComponent(env.organization)}`;
}

function projectUrl(env: DevopsEnv, project: string): string {
  return `${orgUrl(env)}/${encodeURIComponent(project)}`;
}

async function azure(env: DevopsEnv, url: string, method = 'GET', body?: unknown): Promise<unknown> {
  const full = `${url}${url.includes('?') ? '&' : '?'}api-version=${API_VERSION}`;
  const response = await env.fetch(full, {
    method,
    headers: {
      Authorization: env.authorization,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.ok) return response.json();
  if (response.status === 401 || response.status === 403) {
    throw new DevopsError(424, 'Azure DevOps rechazó el PAT.', response.status);
  }
  if (response.status === 404) throw new DevopsError(404, 'No existe en Azure DevOps o no tienes acceso.');
  if (response.status === 400) throw new DevopsError(400, 'Azure DevOps rechazó la consulta (revisa los filtros).');
  throw new DevopsError(502, 'No fue posible consultar Azure DevOps en este momento.');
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
