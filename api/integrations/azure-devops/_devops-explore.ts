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
import { explainMissingRepo } from './_devops-git';
import {
  DevopsError,
  azure,
  findInProjects,
  inEveryProject,
  orgUrl,
  parseId,
  type DevopsEnv,
  type DevopsRequest,
} from './_devops';
import { diagnoseBuild, recentBuilds } from './_devops-builds';
import { huTestPlans } from './_devops-hu-plans';
import { diagnoseRelease, recentReleases, releaseTaskLog } from './_devops-releases';
import { apiUrl } from './_devops-urls';
import { MAX_WIQL_ITEMS, runWiql } from './_devops-wiql';

export { apiUrl, vsrmUrl } from './_devops-urls';
export { logLines, logHighlights, logDigest, releaseLogText } from './_devops-logs';
export { matchPaths, pathOperators, prefixSearch, textOperators } from './_devops-wiql';
export { huTitleKey, planScopeFor } from './_devops-hu-plans';

export const NOT_HANDLED = Symbol('not-handled');

export async function routeExplore(req: DevopsRequest, env: DevopsEnv): Promise<unknown> {
  const [resource, rawId, ...rest] = req.segments;
  if (resource === 'api' && req.method === 'GET' && !rawId) return apiGet(env, req.query['route']);
  if (resource === 'wiql' && req.method === 'POST' && !rawId) return wiql(env, req.body);
  if (resource === 'work-items' && req.method === 'GET' && rawId && rest.length === 1 && rest[0] === 'test-plans') {
    return huTestPlans(env, parseId(rawId), req.query['project']);
  }
  if (resource === 'releases' && req.method === 'GET' && rawId && rest.length === 1 && rest[0] === 'log') {
    const id = parseId(rawId);
    return findInProjects(env, req.query['project'], (p) => releaseTaskLog(env, p, id, req.query));
  }
  if (resource === 'releases' && req.method === 'GET' && !rest.length) {
    const project = req.query['project'];
    if (rawId) {
      const id = parseId(rawId);
      const environmentId = req.query['environmentId'] ? parseId(req.query['environmentId']) : undefined;
      return findInProjects(env, project, (p) => diagnoseRelease(env, p, id, environmentId));
    }
    if (!req.query['definitionId']) {
      const { names, found, unavailable } = await inEveryProject(env, project, (p) =>
        recentReleases(env, p, req.query),
      );
      const releases = newest(
        found.flatMap((r) => r.releases.map((release) => ({ ...release, project: r.project }))),
        (r) => r.created,
        req.query['top'],
      );
      return { project: names.join(', '), releases, unavailable };
    }
    return findInProjects(
      env,
      project,
      (p) => recentReleases(env, p, req.query),
      (r) => r.releases.length > 0,
    );
  }
  if (resource === 'builds' && req.method === 'GET' && !rest.length) {
    const project = req.query['project'];
    if (rawId) {
      const id = parseId(rawId);
      return findInProjects(env, project, (p) => diagnoseBuild(env, p, id));
    }
    if (!req.query['definitionId']) {
      const { names, found, unavailable } = await inEveryProject(env, project, (p) => recentBuilds(env, p, req.query));
      const builds = newest(
        found.flatMap((r) => r.builds.map((build) => ({ ...build, project: r.project }))),
        (b) => b.started ?? b.finished,
        req.query['top'],
      );
      return { project: names.join(', '), builds, unavailable };
    }
    return findInProjects(
      env,
      project,
      (p) => recentBuilds(env, p, req.query),
      (r) => r.builds.length > 0,
    );
  }
  return NOT_HANDLED;
}

/** Lo más reciente primero; lo que aún no empieza (sin fecha) es lo último que se pidió. */
function newest<T>(items: readonly T[], date: (item: T) => string | undefined, top: string | undefined): T[] {
  const at = (item: T) => Date.parse(date(item) ?? '') || Number.MAX_SAFE_INTEGER;
  return [...items].sort((a, b) => at(b) - at(a)).slice(0, Math.min(Math.max(Number(top) || 5, 1), 20));
}

async function apiGet(env: DevopsEnv, raw: string | undefined): Promise<unknown> {
  const url = apiUrl(env, await withCommentsProject(env, raw));
  try {
    return { data: await azure(env, url) };
  } catch (error: unknown) {
    throw await explainMissingRepo(env, url, error);
  }
}

/** Los comentarios solo se leen con el proyecto delante: si la ruta no lo trae, se toma del work item. */
async function withCommentsProject(env: DevopsEnv, raw: string | undefined): Promise<string | undefined> {
  const match = /^\/?(_apis\/wit\/workitems\/(\d{1,10})\/comments.*)$/i.exec((raw || '').trim());
  if (!match) return raw;
  const url = `${orgUrl(env)}/_apis/wit/workitems/${match[2]}?fields=System.TeamProject`;
  const item = (await azure(env, url)) as { fields?: Record<string, unknown> };
  const project = String(item.fields?.['System.TeamProject'] ?? '');
  return project ? `${encodeURIComponent(project)}/${match[1]}` : raw;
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
  const top = Math.min(Math.max(Number(b['top']) || 20, 1), MAX_WIQL_ITEMS);
  return runWiql(env, validWiql(b['query']), top);
}
