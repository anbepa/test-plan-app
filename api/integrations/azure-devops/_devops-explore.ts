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
    if (url.hostname.toLowerCase() === 'dev.azure.com' && decodeURIComponent(segments[0] || '').toLowerCase() === org) {
      segments.shift();
    } else if (url.hostname.toLowerCase() !== `${org}.visualstudio.com`) {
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
  return `${orgUrl(env)}/${path}`;
}

async function apiGet(env: DevopsEnv, raw: string | undefined): Promise<unknown> {
  return { data: await azure(env, apiUrl(env, raw)) };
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
      logTail: r.log?.id ? await logTail(env, base, r.log.id, MAX_LOG_LINES) : undefined,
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

async function logTail(env: DevopsEnv, base: string, logId: number, lines: number): Promise<string> {
  try {
    const data = (await azure(env, `${base}/logs/${logId}`)) as { value?: string[] };
    return (data.value ?? []).slice(-lines).join('\n').slice(-12_000);
  } catch {
    return '(no se pudo leer el log)';
  }
}
