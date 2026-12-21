/**
 * Lecturas generales de Azure DevOps para el Agente de QA: cualquier API de lectura de la
 * organización (GET), consultas WIQL libres y el diagnóstico de una ejecución de pipeline.
 *
 * Seguridad:
 * - Solo GET (y WIQL, que es una consulta SELECT). Nada aquí escribe en Azure.
 * - El host siempre es el de la organización configurada: una URL de otro host u otra
 *   organización se rechaza; nunca se reenvía el PAT a otro destino.
 * - Se bloquean las APIs que exponen credenciales o permisos (service endpoints, secure files,
 *   tokens, seguridad).
 */
import {
  DevopsError,
  MAX_ITEMS,
  azure,
  orgUrl,
  parseId,
  resolveProject,
  runWiql,
  safeText,
  type DevopsEnv,
  type DevopsRequest,
} from './_devops';

export const NOT_HANDLED = Symbol('not-handled');

const BLOCKED_API =
  /(^|\/)_apis\/(serviceendpoint|distributedtask\/securefiles|securefiles|tokens?|tokenadmin|tokenrevocations|security|accesscontrol|accesscontrollists|securitynamespaces|graph\/descriptors|sshkeys)/i;
const MAX_LOG_LINES = 150;
const MAX_FAILED_STEPS = 4;

export async function routeExplore(req: DevopsRequest, env: DevopsEnv): Promise<unknown> {
  const [resource, rawId, ...rest] = req.segments;
  if (resource === 'api' && req.method === 'GET' && !rawId) return apiGet(env, req.query['route']);
  if (resource === 'wiql' && req.method === 'POST' && !rawId) return wiql(env, req.body);
  if (resource === 'work-items' && req.method === 'GET' && rawId && rest.length === 1 && rest[0] === 'test-plans') {
    return huTestPlans(env, parseId(rawId), req.query['project']);
  }
  if (resource === 'releases' && req.method === 'GET' && rawId && rest.length === 1 && rest[0] === 'log') {
    const project = await resolveProject(env, req.query['project']);
    return releaseTaskLog(env, project, parseId(rawId), req.query);
  }
  if (resource === 'releases' && req.method === 'GET' && !rest.length) {
    const project = await resolveProject(env, req.query['project']);
    if (!rawId) return recentReleases(env, project, req.query);
    const environmentId = req.query['environmentId'] ? parseId(req.query['environmentId']) : undefined;
    return diagnoseRelease(env, project, parseId(rawId), environmentId);
  }
  if (resource === 'builds' && req.method === 'GET' && !rest.length) {
    const project = await resolveProject(env, req.query['project']);
    return rawId ? diagnoseBuild(env, project, parseId(rawId)) : recentBuilds(env, project, req.query);
  }
  return NOT_HANDLED;
}

// ─── API de lectura general ─────────────────────────────────────────────────

/**
 * Normaliza lo que manda el agente (ruta relativa o URL completa de la organización) a una URL
 * de la API de la organización. Lanza 400 si sale de la organización o no es una API.
 */
export function apiUrl(env: DevopsEnv, raw: string | undefined): string {
  let path = (raw || '').trim();
  if (!path) throw new DevopsError(400, 'Falta route (ruta de la API, p. ej. "Proyecto/_apis/build/builds/123").');
  if (path.length > 1_000 || /[\u0000-\u001f\\]/.test(path)) throw new DevopsError(400, 'Ruta no válida.');
  if (/^https?:\/\//i.test(path)) {
    const url = new URL(path);
    const org = env.organization.toLowerCase();
    const segments = url.pathname.split('/').filter(Boolean);
    const host = url.hostname.toLowerCase();
    if (
      (host === 'dev.azure.com' || host === 'vsrm.dev.azure.com') &&
      decodeURIComponent(segments[0] || '').toLowerCase() === org
    ) {
      segments.shift();
    } else if (host !== `${org}.visualstudio.com` && host !== `${org}.vsrm.visualstudio.com`) {
      throw new DevopsError(400, 'Solo se pueden leer URLs de la organización de Azure DevOps configurada.');
    }
    path = `${segments.join('/')}${url.search}`;
  }
  path = path.replace(/^\/+/, '');
  const [pathname] = path.split('?');
  if (pathname.split('/').some((s) => s === '..' || s === '.')) throw new DevopsError(400, 'Ruta no válida.');
  if (!/(^|\/)_apis\//i.test(pathname)) {
    throw new DevopsError(400, 'La ruta debe ser de la API (contener "_apis/"). Para pipelines usa inspect_pipeline.');
  }
  if (BLOCKED_API.test(pathname))
    throw new DevopsError(403, 'Esa API no está permitida para el agente (credenciales o permisos).');
  // Las APIs de Release (pipelines clásicos) viven en el host vsrm.
  return `${/(^|\/)_apis\/release\//i.test(pathname) ? vsrmUrl(env) : orgUrl(env)}/${path}`;
}

export function vsrmUrl(env: DevopsEnv): string {
  return `https://vsrm.dev.azure.com/${encodeURIComponent(env.organization)}`;
}

async function apiGet(env: DevopsEnv, raw: string | undefined): Promise<unknown> {
  return { data: await azure(env, apiUrl(env, raw)) };
}

// ─── Planes de prueba (work items) de una HU ────────────────────────────────

/**
 * En la organización, el "plan de pruebas" es un work item (tipo «Plan Evidencia Pruebas»), hijo de
 * la épica, que menciona las HU por id o título en su descripción. No se enlaza a la HU directamente.
 */
export const PLAN_WORK_ITEM_TYPES = ['Plan Evidencia Pruebas', 'Test Plan'];
const PLAN_TYPE = /plan\s+(de\s+)?(evidencia|prueba)|test\s*plan/i;
const MAX_PLAN_CANDIDATES = 400;

interface WitItem {
  id: number;
  fields?: Record<string, unknown>;
  relations?: { rel?: string; url?: string }[];
  _links?: { html?: { href?: string } };
}

const idFromUrl = (url?: string) => Number(url?.match(/workItems\/(\d+)$/i)?.[1]) || 0;
const stripHtml = (html: unknown) =>
  String(html ?? '')
    .replace(/<\s*br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ');
const normalize = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Título sin prefijos de equipo («MYC-», «HU 12 -») para buscarlo dentro de un texto. */
export function huTitleKey(title: string): string {
  return normalize(title.replace(/^\s*([A-Z]{2,6}\s*-|HU\s*#?\d+\s*[-:])\s*/i, ''));
}

/** El párrafo del plan que habla de la HU (después de «HU #id»), para mostrar el alcance. */
export function planScopeFor(description: string, huId: number): string | undefined {
  const text = description.replace(/\n\s*\n/g, '\n');
  const at = text.search(new RegExp(`#?\\b${huId}\\b`));
  if (at < 0) return undefined;
  return text
    .slice(at, at + 500)
    .split(/\n\s*(?=HU\s*#|#\d{5,}|\d+\.\s+[A-ZÁÉÍÓÚ])/)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

async function workItemsBatch(env: DevopsEnv, ids: number[], fields: string[]): Promise<WitItem[]> {
  const out: WitItem[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const data = (await azure(env, `${orgUrl(env)}/_apis/wit/workitemsbatch`, 'POST', {
      ids: ids.slice(i, i + 200),
      fields,
      errorPolicy: 'omit',
    })) as { value?: (WitItem | null)[] };
    out.push(...(data.value ?? []).filter((w): w is WitItem => !!w));
  }
  return out;
}

async function wiqlIds(env: DevopsEnv, query: string): Promise<number[]> {
  try {
    const result = (await azure(env, `${orgUrl(env)}/_apis/wit/wiql?$top=50`, 'POST', { query })) as {
      workItems?: { id: number }[];
    };
    return (result.workItems ?? []).map((w) => w.id);
  } catch {
    return [];
  }
}

/**
 * Planes de prueba (work items) de una HU: busca por id en título y descripción, por el título de la
 * HU en la descripción, entre los hijos de la épica (y demás ancestros) y entre los relacionados.
 */
async function huTestPlans(env: DevopsEnv, huId: number, rawProject?: string) {
  const hu = (await azure(env, `${orgUrl(env)}/_apis/wit/workitems/${huId}?$expand=relations`)) as WitItem;
  const f = hu.fields ?? {};
  const title = String(f['System.Title'] ?? '');
  const project = rawProject ? await resolveProject(env, rawProject) : String(f['System.TeamProject'] ?? '');
  const related = new Map<number, string>();
  for (const r of hu.relations ?? []) {
    const id = idFromUrl(r.url);
    if (id && r.rel !== 'System.LinkTypes.Hierarchy-Reverse') related.set(id, 'relacionado con la HU');
  }

  // Ancestros (Feature, Épica…) hasta 3 niveles, con sus hijos.
  const ancestors: { id: number; type: string; title: string }[] = [];
  const children = new Map<number, string>();
  let parentId = idFromUrl((hu.relations ?? []).find((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse')?.url);
  for (let level = 0; parentId && level < 3; level++) {
    const parent = (await azure(env, `${orgUrl(env)}/_apis/wit/workitems/${parentId}?$expand=relations`)) as WitItem;
    const pf = parent.fields ?? {};
    const type = String(pf['System.WorkItemType'] ?? '');
    ancestors.push({ id: parent.id, type, title: String(pf['System.Title'] ?? '') });
    for (const r of parent.relations ?? []) {
      const id = idFromUrl(r.url);
      if (id && id !== huId && r.rel === 'System.LinkTypes.Hierarchy-Forward' && !children.has(id))
        children.set(id, `hijo de ${type || 'padre'} ${parent.id}`);
    }
    if (/epic|[eé]pica/i.test(type)) break;
    parentId = idFromUrl((parent.relations ?? []).find((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse')?.url);
  }

  // Búsqueda por texto (id en título/descripción y título de la HU en la descripción).
  const types = PLAN_WORK_ITEM_TYPES.map((t) => `'${t}'`).join(', ');
  const scope = project ? `[System.TeamProject] = '${project.replace(/'/g, "''")}' AND ` : '';
  // Frase del título (con tildes, sin prefijo ni comillas) para la búsqueda de texto completo de Azure.
  const key = title
    .replace(/^\s*([A-Z]{2,6}\s*-|HU\s*#?\d+\s*[-:])\s*/i, '')
    .replace(/['"«»]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .join(' ');
  const [byId, byTitle] = await Promise.all([
    wiqlIds(
      env,
      `SELECT [System.Id] FROM WorkItems WHERE ${scope}[System.WorkItemType] IN (${types}) AND ([System.Title] CONTAINS '${huId}' OR [System.Description] CONTAINS WORDS '${huId}') ORDER BY [System.ChangedDate] DESC`,
    ),
    key.length >= 12
      ? wiqlIds(
          env,
          `SELECT [System.Id] FROM WorkItems WHERE ${scope}[System.WorkItemType] IN (${types}) AND [System.Description] CONTAINS WORDS '${key}' ORDER BY [System.ChangedDate] DESC`,
        )
      : Promise.resolve([] as number[]),
  ]);

  const candidates = [...new Set([...byId, ...byTitle, ...related.keys(), ...children.keys()])].slice(
    0,
    MAX_PLAN_CANDIDATES,
  );
  const items = candidates.length
    ? await workItemsBatch(env, candidates, [
        'System.Id',
        'System.WorkItemType',
        'System.Title',
        'System.State',
        'System.IterationPath',
        'System.AssignedTo',
        'System.ChangedDate',
        'System.Description',
      ])
    : [];
  const titleKey = huTitleKey(title);
  const idRx = new RegExp(`(^|[^0-9])${huId}([^0-9]|$)`);
  const plans = items
    .filter((w) => PLAN_TYPE.test(String(w.fields?.['System.WorkItemType'] ?? '')))
    .map((w) => {
      const wf = w.fields ?? {};
      const description = stripHtml(wf['System.Description']);
      const planTitle = String(wf['System.Title'] ?? '');
      const reasons: string[] = [];
      if (idRx.test(planTitle)) reasons.push('el título menciona la HU');
      if (idRx.test(description)) reasons.push('la descripción menciona la HU por id');
      if (titleKey.length >= 12 && normalize(description).includes(titleKey))
        reasons.push('la descripción menciona la HU por título');
      if (related.has(w.id)) reasons.push(related.get(w.id)!);
      if (children.has(w.id)) reasons.push(children.get(w.id)!);
      const assigned = wf['System.AssignedTo'] as { displayName?: string } | string | undefined;
      return {
        id: w.id,
        title: planTitle,
        type: String(wf['System.WorkItemType'] ?? ''),
        state: String(wf['System.State'] ?? ''),
        iteration: String(wf['System.IterationPath'] ?? '') || undefined,
        assignedTo: typeof assigned === 'string' ? assigned : assigned?.displayName,
        changed: String(wf['System.ChangedDate'] ?? '') || undefined,
        mentionsHu: reasons.some((r) => r.startsWith('la descripción') || r.startsWith('el título')),
        reasons,
        scope: planScopeFor(description, huId),
        url: `${orgUrl(env)}/_workitems/edit/${w.id}`,
      };
    })
    .sort((a, b) => Number(b.mentionsHu) - Number(a.mentionsHu) || (b.changed || '').localeCompare(a.changed || ''));

  return {
    hu: { id: huId, title, type: String(f['System.WorkItemType'] ?? ''), project },
    ancestors,
    plans,
  };
}

// ─── WIQL ───────────────────────────────────────────────────────────────────

export function validWiql(raw: unknown): string {
  const query = typeof raw === 'string' ? raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim() : '';
  if (!query) throw new DevopsError(400, 'Falta query (WIQL).');
  if (query.length > 4_000) throw new DevopsError(400, 'La consulta supera 4000 caracteres.');
  if (!/^select\s/i.test(query)) throw new DevopsError(400, 'La consulta WIQL debe empezar con SELECT.');
  return query;
}

async function wiql(env: DevopsEnv, body: unknown): Promise<unknown> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const top = Math.min(Math.max(Number(b['top']) || 20, 1), MAX_ITEMS);
  return runWiql(env, validWiql(b['query']), top);
}

// ─── Pipelines ──────────────────────────────────────────────────────────────

interface AzureBuild {
  id: number;
  buildNumber?: string;
  status?: string;
  result?: string;
  reason?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  startTime?: string;
  finishTime?: string;
  definition?: { id?: number; name?: string; path?: string };
  repository?: { id?: string; name?: string; type?: string };
  requestedFor?: { displayName?: string };
  _links?: { web?: { href?: string } };
}

interface TimelineRecord {
  id: string;
  parentId?: string | null;
  type?: string;
  name?: string;
  state?: string;
  result?: string | null;
  order?: number;
  errorCount?: number;
  warningCount?: number;
  issues?: { type?: string; message?: string }[] | null;
  log?: { id?: number } | null;
}

function buildSummary(b: AzureBuild) {
  return {
    id: b.id,
    number: b.buildNumber,
    status: b.status,
    result: b.result,
    reason: b.reason,
    branch: b.sourceBranch,
    commit: b.sourceVersion,
    started: b.startTime,
    finished: b.finishTime,
    pipeline: b.definition ? { id: b.definition.id, name: b.definition.name, folder: b.definition.path } : undefined,
    repository: b.repository ? { id: b.repository.id, name: b.repository.name, type: b.repository.type } : undefined,
    requestedFor: b.requestedFor?.displayName,
    url: b._links?.web?.href,
  };
}

async function recentBuilds(env: DevopsEnv, project: string, query: DevopsRequest['query']) {
  const definitionId = query['definitionId'] ? parseId(query['definitionId']) : undefined;
  const branch = safeText(query['branch'], 200);
  const top = Math.min(Math.max(Number(query['top']) || 5, 1), 20);
  const params = [
    `$top=${top}`,
    'queryOrder=queueTimeDescending',
    ...(definitionId ? [`definitions=${definitionId}`] : []),
    ...(branch
      ? [`branchName=${encodeURIComponent(branch.startsWith('refs/') ? branch : `refs/heads/${branch}`)}`]
      : []),
  ];
  const data = (await azure(
    env,
    `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/builds?${params.join('&')}`,
  )) as {
    value?: AzureBuild[];
  };
  return { project, builds: (data.value ?? []).map(buildSummary) };
}

/** Ejecución con sus etapas, los pasos fallidos, sus errores y el final de sus logs. */
async function diagnoseBuild(env: DevopsEnv, project: string, id: number) {
  const base = `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/builds/${id}`;
  const build = (await azure(env, base)) as AzureBuild;
  let records: TimelineRecord[] = [];
  try {
    records = ((await azure(env, `${base}/timeline`)) as { records?: TimelineRecord[] }).records ?? [];
  } catch {
    records = [];
  }
  const byOrder = (a: TimelineRecord, b: TimelineRecord) => (a.order ?? 0) - (b.order ?? 0);
  const stages = records
    .filter((r) => r.type === 'Stage')
    .sort(byOrder)
    .map((r) => ({ name: r.name, state: r.state, result: r.result }));
  const failed = records
    .filter((r) => r.type === 'Task' && (r.result === 'failed' || (r.errorCount ?? 0) > 0))
    .sort(byOrder)
    .slice(0, MAX_FAILED_STEPS);
  const parents = new Map(records.map((r) => [r.id, r]));
  const failedSteps = await Promise.all(
    failed.map(async (r) => ({
      name: r.name,
      job: r.parentId ? parents.get(r.parentId)?.name : undefined,
      result: r.result,
      logId: r.log?.id,
      errors: (r.issues ?? [])
        .filter((i) => i.type === 'error')
        .map((i) => (i.message || '').slice(0, 600))
        .slice(0, 10),
      ...(r.log?.id ? await buildLogDigest(env, base, r.log.id) : {}),
    })),
  );
  const warnings = records
    .flatMap((r) => (r.issues ?? []).filter((i) => i.type === 'warning').map((i) => `${r.name}: ${i.message}`))
    .slice(0, 10);
  return {
    project,
    build: buildSummary(build),
    yamlFile: await yamlFileOf(env, project, build),
    stages,
    failedSteps,
    warnings,
  };
}

/** Archivo YAML del pipeline (para leerlo y proponer mejoras). */
async function yamlFileOf(env: DevopsEnv, project: string, build: AzureBuild): Promise<string | undefined> {
  if (!build.definition?.id) return undefined;
  try {
    const def = (await azure(
      env,
      `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/definitions/${build.definition.id}`,
    )) as { process?: { yamlFilename?: string } };
    return def.process?.yamlFilename;
  } catch {
    return undefined;
  }
}

async function buildLogDigest(
  env: DevopsEnv,
  base: string,
  logId: number,
): Promise<{ logTail: string; logHighlights?: string; logLines?: number }> {
  try {
    const data = (await azure(env, `${base}/logs/${logId}`)) as { value?: string[] };
    return logDigest((data.value ?? []).join('\n'));
  } catch {
    return { logTail: '(no se pudo leer el log)' };
  }
}

// ─── Análisis de logs ───────────────────────────────────────────────────────

/** Líneas que suelen traer la causa real (Gradle, Maven, JUnit/Serenity, npm, scripts, Azure). */
const STRONG_LOG =
  /##\[error\]|FAILURE:|What went wrong|BUILD FAILED|Execution failed for task|> Task \S+ FAILED|\d+ tests? completed, \d+ failed|There were failing tests|Tests run: \d+, Failures: [1-9]|Tests run: \d+, Failures: \d+, Errors: [1-9]|Caused by:|Could not resolve|Could not find|Compilation failed|npm ERR!|exited with code [1-9]|exit code [1-9]|Process completed with exit code [1-9]/i;
const WEAK_LOG =
  /\bFAILED\b|\b\w*(Exception|Error)\b:|\bERROR\b|AssertionError|expected:? .* but (was|got)|\bTimeout(Exception)?\b|Connection refused|Unauthorized|\b40[134]\b|\b50[023]\b/;
const TIMESTAMP = /^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z\s?/;
const HIGHLIGHT_MAX_LINES = 180;
const HIGHLIGHT_MAX_CHARS = 12_000;

/** Quita la marca de tiempo de Azure al inicio de cada línea (ahorra espacio). */
export function logLines(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(TIMESTAMP, ''));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

/**
 * Busca en TODO el log las líneas de error (con contexto) en vez de quedarse con el final:
 * en Gradle/Maven la causa ("What went wrong", "> Task :test FAILED", "N tests completed, M failed")
 * suele estar lejos del final. Prioriza las señales fuertes; devuelve "" si no hay nada.
 */
export function logHighlights(lines: string[], pattern?: RegExp): string {
  const ranges: { from: number; to: number; strong: boolean }[] = [];
  lines.forEach((line, i) => {
    const strong = pattern ? pattern.test(line) : STRONG_LOG.test(line);
    if (!strong && (pattern || !WEAK_LOG.test(line))) return;
    const wide = /What went wrong|FAILURE:|Caused by:|failing tests|tests? completed/i.test(line);
    ranges.push({ from: Math.max(0, i - 2), to: Math.min(lines.length - 1, i + (wide ? 8 : 3)), strong });
  });
  if (!ranges.length) return '';
  // Primero las fuertes, luego las débiles, hasta el tope; después se ordenan por línea y se unen.
  const picked: typeof ranges = [];
  let budget = HIGHLIGHT_MAX_LINES;
  for (const r of [...ranges.filter((x) => x.strong), ...ranges.filter((x) => !x.strong)]) {
    if (budget <= 0) break;
    const size = r.to - r.from + 1;
    picked.push(size > budget ? { ...r, to: r.from + budget - 1 } : r);
    budget -= size;
  }
  picked.sort((a, b) => a.from - b.from);
  const merged: { from: number; to: number }[] = [];
  for (const r of picked) {
    const last = merged[merged.length - 1];
    if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else merged.push({ from: r.from, to: r.to });
  }
  const out = merged.map((r) =>
    [`— líneas ${r.from + 1}-${r.to + 1} —`, ...lines.slice(r.from, r.to + 1).map((l) => l.slice(0, 400))].join('\n'),
  );
  const text = out.join('\n');
  return text.length > HIGHLIGHT_MAX_CHARS ? `${text.slice(0, HIGHLIGHT_MAX_CHARS)}\n…[recortado]` : text;
}

/** Resumen de un log: errores encontrados en todo el log + el final. */
export function logDigest(text: string): { logTail: string; logHighlights?: string; logLines: number } {
  const lines = logLines(text);
  const highlights = logHighlights(lines);
  return {
    logLines: lines.length,
    logHighlights: highlights || undefined,
    logTail: lines
      .slice(-(highlights ? 60 : MAX_LOG_LINES))
      .join('\n')
      .slice(-12_000),
  };
}

// ─── Releases (pipelines clásicos) ──────────────────────────────────────────

interface AzureRelease {
  id: number;
  name?: string;
  status?: string;
  reason?: string;
  createdOn?: string;
  createdBy?: { displayName?: string };
  releaseDefinition?: { id?: number; name?: string; path?: string };
  artifacts?: { alias?: string; definitionReference?: Record<string, { name?: string; id?: string }> }[];
  environments?: AzureReleaseEnvironment[];
  _links?: { web?: { href?: string } };
}

interface AzureReleaseTask {
  id: number;
  name?: string;
  status?: string;
  issues?: { issueType?: string; message?: string }[];
}

interface AzureReleaseEnvironment {
  id: number;
  name?: string;
  status?: string;
  deploySteps?: {
    attempt?: number;
    status?: string;
    releaseDeployPhases?: {
      id: number;
      name?: string;
      status?: string;
      deploymentJobs?: { job?: AzureReleaseTask; tasks?: AzureReleaseTask[] }[];
    }[];
  }[];
}

function releaseSummary(r: AzureRelease) {
  const artifact = r.artifacts?.[0]?.definitionReference;
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    reason: r.reason,
    created: r.createdOn,
    createdBy: r.createdBy?.displayName,
    pipeline: r.releaseDefinition
      ? { id: r.releaseDefinition.id, name: r.releaseDefinition.name, folder: r.releaseDefinition.path }
      : undefined,
    artifact: artifact
      ? { name: artifact['definition']?.name, version: artifact['version']?.name, branch: artifact['branch']?.name }
      : undefined,
    environments: (r.environments ?? []).map((e) => ({ name: e.name, status: e.status })),
    url: r._links?.web?.href,
  };
}

async function recentReleases(env: DevopsEnv, project: string, query: DevopsRequest['query']) {
  const definitionId = query['definitionId'] ? parseId(query['definitionId']) : undefined;
  const top = Math.min(Math.max(Number(query['top']) || 5, 1), 20);
  const params = [`$top=${top}`, '$expand=environments', ...(definitionId ? [`definitionId=${definitionId}`] : [])];
  const data = (await azure(
    env,
    `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release/releases?${params.join('&')}`,
  )) as { value?: AzureRelease[] };
  return { project, releases: (data.value ?? []).map(releaseSummary) };
}

const FAILED_RELEASE = new Set(['failed', 'rejected', 'canceled', 'partiallySucceeded', 'skipped']);
const FAILED_TASK = new Set(['failed', 'failure', 'partiallySucceeded', 'succeededWithIssues', 'canceled']);

/**
 * Release con sus ambientes y las tareas fallidas (o con problemas) del último intento: errores,
 * las líneas de error encontradas en TODO el log y el final del log. Con environmentId, solo ese ambiente.
 */
async function diagnoseRelease(env: DevopsEnv, project: string, id: number, environmentId?: number) {
  const base = `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release/releases/${id}`;
  const release = (await azure(env, base)) as AzureRelease;
  const failed: {
    environment: AzureReleaseEnvironment;
    phase: { id: number; name?: string };
    job?: string;
    task: AzureReleaseTask;
  }[] = [];
  const scoped = (release.environments ?? []).filter((e) => !environmentId || e.id === environmentId);
  for (const environment of scoped) {
    const attempt = [...(environment.deploySteps ?? [])].sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0))[0];
    for (const phase of attempt?.releaseDeployPhases ?? []) {
      for (const job of phase.deploymentJobs ?? []) {
        for (const task of job.tasks ?? []) {
          const errors = (task.issues ?? []).some((i) => /error/i.test(i.issueType || ''));
          if (FAILED_TASK.has(task.status || '') || errors)
            failed.push({ environment, phase, job: job.job?.name, task });
        }
      }
    }
  }
  const failedSteps = await Promise.all(
    failed.slice(0, MAX_FAILED_STEPS).map(async ({ environment, phase, job, task }) => ({
      environment: environment.name,
      environmentId: environment.id,
      phaseId: phase.id,
      taskId: task.id,
      name: task.name,
      job: job || phase.name,
      result: task.status,
      errors: (task.issues ?? [])
        .filter((i) => /error/i.test(i.issueType || ''))
        .map((i) => (i.message || '').slice(0, 600))
        .slice(0, 10),
      ...logDigest(
        await releaseLogText(
          env,
          `${base}/environments/${environment.id}/deployPhases/${phase.id}/tasks/${task.id}/logs`,
        ),
      ),
    })),
  );
  const environments = (release.environments ?? []).map((e) => ({
    id: e.id,
    name: e.name,
    status: e.status,
    failed: FAILED_RELEASE.has(e.status || ''),
  }));
  const tasks = scoped.flatMap((environment) => {
    const attempt = [...(environment.deploySteps ?? [])].sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0))[0];
    return (attempt?.releaseDeployPhases ?? []).flatMap((phase) =>
      (phase.deploymentJobs ?? []).flatMap((job) =>
        (job.tasks ?? []).map((t) => ({
          environment: environment.name,
          environmentId: environment.id,
          phaseId: phase.id,
          taskId: t.id,
          name: t.name,
          status: t.status,
        })),
      ),
    );
  });
  return {
    project,
    release: releaseSummary(release),
    environments,
    focusEnvironmentId: environmentId,
    failedSteps,
    tasks: tasks.slice(0, 40),
  };
}

/**
 * Log de una tarea de Release: con grep (texto o regex) devuelve las coincidencias con contexto;
 * con start/end un rango de líneas; sin nada, las líneas de error encontradas y el final.
 */
async function releaseTaskLog(env: DevopsEnv, project: string, id: number, query: DevopsRequest['query']) {
  const environmentId = parseId(query['environmentId']);
  const phaseId = parseId(query['phaseId']);
  const taskId = parseId(query['taskId']);
  const url = `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release/releases/${id}/environments/${environmentId}/deployPhases/${phaseId}/tasks/${taskId}/logs`;
  const lines = logLines(await releaseLogText(env, url));
  const grep = safeText(query['grep'], 200);
  const start = Math.max(Number(query['start']) || 0, 0);
  const end = Math.max(Number(query['end']) || 0, 0);
  if (grep) {
    let pattern: RegExp;
    try {
      pattern = new RegExp(grep, 'i');
    } catch {
      pattern = new RegExp(grep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    return { project, totalLines: lines.length, grep, text: logHighlights(lines, pattern) || 'Sin coincidencias.' };
  }
  if (start || end) {
    const from = Math.max((start || 1) - 1, 0);
    const to = Math.min(end || from + 300, from + 400, lines.length);
    return {
      project,
      totalLines: lines.length,
      range: [from + 1, to],
      text: lines
        .slice(from, to)
        .map((l, i) => `${from + i + 1}: ${l.slice(0, 400)}`)
        .join('\n')
        .slice(0, 16_000),
    };
  }
  const digest = logDigest(lines.join('\n'));
  return { project, totalLines: lines.length, text: digest.logHighlights || '', tail: digest.logTail };
}

const MAX_LOG_BYTES = 6_000_000;

/** Log completo en texto plano de una tarea de Release (hasta ~6 MB). */
export async function releaseLogText(env: DevopsEnv, url: string): Promise<string> {
  try {
    const full = `${url}${url.includes('?') ? '&' : '?'}api-version=7.1`;
    const response = await env.fetch(full, {
      method: 'GET',
      headers: { Authorization: env.authorization, Accept: 'text/plain' },
    });
    if (!response.ok || !response.text) return '(no se pudo leer el log)';
    const text = await response.text();
    return text.length > MAX_LOG_BYTES ? text.slice(-MAX_LOG_BYTES) : text;
  } catch {
    return '(no se pudo leer el log)';
  }
}
