/**
 * Conexión de GitHub (origen del código) por usuario y despacho de rutas
 * GitHub del agente de código. Lo usa [...path].ts; la conexión se guarda con
 * `GithubReposConnectionGateway` y el índice con `CodeIndexGateway`.
 *
 * Rutas propias (bajo /api/integrations/code-agent):
 *   GET    github/connection   -> vista de la conexión (sin token) o null
 *   POST   github/connection   { owner, repoFilter?, token?, enabled? } -> valida y guarda
 *   DELETE github/connection   -> desconecta
 *
 * El resto de rutas usa GitHub cuando el cliente envía "X-Code-Provider: github".
 */
import type {
  CodeIndexGateway,
  GithubReposConnection,
  GithubReposConnectionGateway,
} from '../../_core/ports';
import { CodeAgentError, type RouteBody, type RouteQuery } from './_code-common';
import * as codeIndex from './_code-index';
import type { AzureLinks } from './_github-hu-changes';
import * as github from './_github-repos-core';
import * as snapshots from './_repo-snapshot';

// Índice y copias de repos: usan zlib, por eso los conecta este módulo y no el núcleo de GitHub.
const services: github.GithubServices = { codeIndex, snapshots };

export interface GithubRequest {
  connections: GithubReposConnectionGateway;
  codeIndexStore: CodeIndexGateway;
  userId: string;
  route: string;
  method: string;
  query?: RouteQuery | null;
  body?: RouteBody | null;
  headers?: Record<string, string | string[] | undefined>;
  loadAzureLinks?: (workItemId: unknown) => Promise<AzureLinks | null>;
}

function toView(row: GithubReposConnection | null | undefined, extra: Record<string, unknown> = {}) {
  if (!row) return null;
  return {
    id: row.id,
    owner: row.owner,
    repoFilter: row.repo_filter || '',
    enabled: !!row.enabled,
    status: row.status,
    tokenHint: row.token_hint,
    lastValidatedAt: row.last_validated_at,
    updatedAt: row.updated_at,
    ...extra,
  };
}

async function handleConnectionRoute(
  connections: GithubReposConnectionGateway,
  userId: string,
  method: string,
  body: RouteBody | null | undefined,
) {
  if (method === 'GET') {
    return toView(await connections.findWithSecret(userId));
  }
  if (method === 'DELETE') {
    await connections.remove(userId);
    return { success: true };
  }
  if (method === 'POST') {
    const b: RouteBody = body || {};
    const parsed = github.parseOwnerInput(b.owner);
    const repoFilter = String(b.repoFilter != null && String(b.repoFilter).trim() ? b.repoFilter : parsed.repo || '').trim();
    const existing = await connections.findWithSecret(userId);
    const newToken = String(b.token || '').trim();
    const token = newToken || (existing && existing.token) || '';
    if (!token) throw new CodeAgentError(400, 'El token de GitHub es obligatorio.');

    const summary = await github.validateGithubConnection(token, parsed.owner, repoFilter);
    if (!summary.repositories) {
      if (!repoFilter) {
        throw new CodeAgentError(400, `El token (usuario ${summary.login}) no ve repositorios de ${parsed.owner}. Usa un token con alcance "repo", autorizado para la organización (SSO), de una cuenta con acceso a esos repositorios.`);
      }
      throw new CodeAgentError(400, repoFilter
        ? `El token no ve repositorios de ${parsed.owner} que empiecen por "${repoFilter}". Revisa el filtro, el acceso del token o la autorización SSO.`
        : `El token no ve repositorios de ${parsed.owner}.`);
    }

    const row = await connections.save(userId, {
      owner: parsed.owner,
      repoFilter,
      enabled: b.enabled !== false,
      token: newToken || null,
      status: 'connected',
    });
    return toView(row, { login: summary.login, repositories: summary.repositories, sample: summary.sample });
  }
  throw new CodeAgentError(405, 'Método no permitido.');
}

/**
 * Atiende la petición si le corresponde a GitHub. Devuelve { handled: false }
 * para que el llamador siga con Azure.
 */
async function maybeHandleGithub({
  connections,
  codeIndexStore,
  userId,
  route,
  method,
  query,
  body,
  headers,
  loadAzureLinks,
}: GithubRequest): Promise<{ handled: false } | { handled: true; result: unknown }> {
  if (route === 'github/connection') {
    return { handled: true, result: await handleConnectionRoute(connections, userId, method, body) };
  }
  const raw = headers && (headers['x-code-provider'] || headers['X-Code-Provider']);
  const provider = String(Array.isArray(raw) ? raw[0] : raw || '').toLowerCase();
  if (provider !== 'github') return { handled: false };

  const connection = await connections.findWithSecret(userId);
  if (!connection || !connection.token) {
    throw new CodeAgentError(404, 'GitHub no está configurado: agrega la conexión en Configuración → GitHub (código).');
  }
  try {
    // Enlaces de la HU en Azure Boards (commits migrados a GitHub); si Azure falla, se sigue sin ellos.
    const azureLinks = route === 'work-item-changes' && typeof loadAzureLinks === 'function'
      ? await loadAzureLinks(query && query.workItemId).catch(() => null)
      : null;
    const result = await github.handleGithubRoute({
      route, method, query, body, owner: connection.owner, repoFilter: connection.repo_filter, token: connection.token, db: codeIndexStore, azureLinks, services,
    });
    return { handled: true, result };
  } catch (error) {
    if (error instanceof CodeAgentError && error.status === 401) {
      await connections.markExpired(userId);
      throw new CodeAgentError(424, 'El token de GitHub fue rechazado (vencido o revocado). Actualízalo en Configuración → GitHub (código).');
    }
    throw error;
  }
}

export { maybeHandleGithub };
