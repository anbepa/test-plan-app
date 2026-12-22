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
  parseId,
  resolveProject,
  runWiql,
  type DevopsEnv,
  type DevopsRequest,
} from './_devops';
import { diagnoseBuild, recentBuilds } from './_devops-builds';
import { huTestPlans } from './_devops-hu-plans';
import { diagnoseRelease, recentReleases, releaseTaskLog } from './_devops-releases';
import { apiUrl } from './_devops-urls';

export { apiUrl, vsrmUrl } from './_devops-urls';
export { logLines, logHighlights, logDigest, releaseLogText } from './_devops-logs';
export { PLAN_WORK_ITEM_TYPES, huTitleKey, planScopeFor } from './_devops-hu-plans';

export const NOT_HANDLED = Symbol('not-handled');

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
