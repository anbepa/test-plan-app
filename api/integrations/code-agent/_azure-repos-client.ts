/** Consultas de solo lectura a Azure Repos: proyectos, repositorios, ramas, árbol y archivos. */
import { http } from './_code-http';
import {
  CodeAgentError,
  commitCount,
  type CommitSummary,
  type ErrorLike,
  isReadableFile,
  LIMITS,
  normalizeRepoPath,
  type RepoSource,
  type RepoVersion,
  type VersionType,
} from './_code-common';

const API_VERSION = '7.1';
const DEFAULT_TIMEOUT_MS = 15000;

/** Lista de Azure DevOps (`{ value: [...] }`). */
export interface AzureList<T> {
  value?: T[];
  count?: number;
}

/** Repositorio de Azure Repos (solo lo que se lee). */
export interface AzureRepo {
  id: string;
  name: string;
  isDisabled?: boolean;
  defaultBranch?: string;
  project?: { id?: string };
}

/** Cambio de archivo en un commit o comparación (solo lo que se lee). */
export interface AzureChange {
  changeType?: string;
  originalPath?: string;
  item?: { path: string; isFolder?: boolean; gitObjectType?: string };
}

interface AzureItem {
  path: string;
  isFolder?: boolean;
  gitObjectType?: string;
  content?: unknown;
}

export interface RepoTree {
  scopePath: string;
  totalFiles: number;
  readableFiles: number;
  truncated: boolean;
  files: string[];
}

function buildBaseUrl(organization: string): string {
  return `https://dev.azure.com/${encodeURIComponent(organization)}`;
}

/** GET a Azure Repos; `T` es la forma esperada de la respuesta (JSON de Azure, sin validar). */
function azureRepoGet<T = unknown>(url: string, pat: string): Promise<T> {
  return azureRepoRequest<T>(url, pat);
}

/** POST de solo lectura (p. ej. Code Search). */
function azureRepoPost<T = unknown>(url: string, pat: string, body: unknown): Promise<T> {
  return azureRepoRequest<T>(url, pat, body);
}

async function azureRepoRequest<T>(url: string, pat: string, body?: unknown): Promise<T> {
  const timeoutMs = Number(process.env['AZURE_DEVOPS_TIMEOUT_MS'] || DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const basicToken = Buffer.from(`:${pat}`).toString('base64');
    const response = await http.fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Basic ${basicToken}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    // Azure responde 203 + HTML de login cuando el PAT no es válido.
    if (response.status === 203) {
      throw new CodeAgentError(401, 'PAT inválido, vencido o revocado.');
    }

    const data: T = await response.json().catch(() => ({}));

    if (!response.ok) {
      // 401 = PAT vencido/revocado; 403 = PAT válido sin el alcance de código.
      if (response.status === 401) {
        throw new CodeAgentError(401, 'PAT inválido, vencido o revocado.');
      }
      if (response.status === 403) {
        throw new CodeAgentError(403, 'El PAT no tiene permiso para leer código. Genera un PAT con el alcance "Code (Read)" y vuelve a guardar la conexión de Azure DevOps.');
      }
      if (response.status === 404) {
        throw new CodeAgentError(404, 'No se encontró el recurso en Azure Repos (proyecto, repositorio, rama o archivo).');
      }
      throw new CodeAgentError(502, 'No fue posible consultar Azure Repos en este momento.');
    }

    return data;
  } catch (error) {
    if (error instanceof CodeAgentError) throw error;
    const message = (error as ErrorLike)?.message || String(error);
    if (message.includes('aborted')) {
      throw new CodeAgentError(504, 'La consulta a Azure Repos excedió el tiempo de espera.');
    }
    throw new CodeAgentError(502, 'Error de conexión con Azure Repos.');
  } finally {
    clearTimeout(timeoutId);
  }
}

function versionQuery(version: string, versionType: VersionType = 'branch'): string {
  return `versionDescriptor.version=${encodeURIComponent(version)}&versionDescriptor.versionType=${versionType}`;
}

function repoBase(organization: string, project: string, repositoryId: string): string {
  return `${buildBaseUrl(organization)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}`;
}

/** Acceso mínimo al repositorio (`RepoSource`) sobre Azure Repos. */
function azureSource(organization: string, pat: string): RepoSource {
  return {
    content: (project, repositoryId, version, path, versionType = 'commit') =>
      fetchFileContent(organization, pat, project, repositoryId, version, path, versionType),
    treeFiles: (project, repositoryId, commit) =>
      getTree(organization, pat, project, repositoryId, { version: commit, versionType: 'commit' }, '/').then((tree) => tree.files),
  };
}

// ---------------------------------------------------------------------------
// Operaciones de Azure Repos
// ---------------------------------------------------------------------------

async function listProjects(organization: string, pat: string): Promise<{ id: string; name: string }[]> {
  const data = await azureRepoGet<AzureList<{ id: string; name: string }>>(
    `${buildBaseUrl(organization)}/_apis/projects?$top=500&api-version=${API_VERSION}`,
    pat,
  );
  return (data.value || [])
    .map((project) => ({ id: project.id, name: project.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function listRepositories(organization: string, pat: string, project: string) {
  const data = await azureRepoGet<AzureList<AzureRepo>>(
    `${buildBaseUrl(organization)}/${encodeURIComponent(project)}/_apis/git/repositories?api-version=${API_VERSION}`,
    pat
  );
  return (data.value || [])
    .filter((repo) => !repo.isDisabled)
    .map((repo) => ({
      id: repo.id,
      name: repo.name,
      defaultBranch: String(repo.defaultBranch || '').replace(/^refs\/heads\//, ''),
      projectId: repo.project && repo.project.id,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function listBranches(organization: string, pat: string, project: string, repositoryId: string) {
  const data = await azureRepoGet<AzureList<{ name?: string; objectId?: string }>>(
    `${repoBase(organization, project, repositoryId)}/refs?filter=heads/&$top=1000&api-version=${API_VERSION}`,
    pat
  );
  return (data.value || [])
    .map((ref) => ({ name: String(ref.name || '').replace(/^refs\/heads\//, ''), commitId: ref.objectId }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Últimos commits de una rama (la principal si no se indica): quién cambió qué y cuándo. */
async function listCommits(
  organization: string,
  pat: string,
  project: string,
  repositoryId: string,
  branch: unknown,
  top: unknown,
): Promise<CommitSummary[]> {
  const params = [
    `searchCriteria.$top=${commitCount(top)}`,
    ...(branch ? [`searchCriteria.itemVersion.version=${encodeURIComponent(String(branch))}`] : []),
    `api-version=${API_VERSION}`,
  ];
  const data = await azureRepoGet<AzureList<AzureCommit>>(
    `${repoBase(organization, project, repositoryId)}/commits?${params.join('&')}`,
    pat,
  );
  return (data.value || []).map((c) => ({
    id: String(c.commitId || '').slice(0, 8),
    author: c.author?.name || '',
    date: c.author?.date || '',
    message: String(c.comment || '').split('\n')[0],
  }));
}

interface AzureCommit {
  commitId?: string;
  comment?: string;
  author?: { name?: string; date?: string };
}

/**
 * Árbol de archivos legibles de la rama (un solo llamado a Azure).
 * Devuelve solo rutas de código/texto, sin carpetas excluidas ni secretos.
 */
async function getTree(
  organization: string,
  pat: string,
  project: string,
  repositoryId: string,
  ver: RepoVersion,
  scopePath: unknown,
): Promise<RepoTree> {
  const scope = normalizeRepoPath(scopePath);
  const url = `${repoBase(organization, project, repositoryId)}/items?scopePath=${encodeURIComponent(scope)}`
    + `&recursionLevel=Full&${versionQuery(ver.version, ver.versionType)}&api-version=${API_VERSION}`;
  const data = await azureRepoGet<AzureList<AzureItem>>(url, pat);

  const allFiles = (data.value || []).filter((item) => !item.isFolder && item.gitObjectType !== 'tree');
  const readable = allFiles.map((item) => item.path).filter(isReadableFile);

  return {
    scopePath: scope,
    totalFiles: allFiles.length,
    readableFiles: readable.length,
    truncated: readable.length > LIMITS.maxTreeItems,
    files: readable.slice(0, LIMITS.maxTreeItems),
  };
}

async function fetchFileContent(
  organization: string,
  pat: string,
  project: string,
  repositoryId: string,
  version: string,
  path: string,
  versionType: VersionType = 'branch',
): Promise<string> {
  const url = `${repoBase(organization, project, repositoryId)}/items?path=${encodeURIComponent(path)}`
    + `&includeContent=true&${versionQuery(version, versionType)}&api-version=${API_VERSION}`;
  const data = await azureRepoGet<AzureItem>(url, pat);
  return typeof data.content === 'string' ? data.content : '';
}

export {
  API_VERSION,
  azureRepoGet,
  azureRepoPost,
  azureSource,
  buildBaseUrl,
  fetchFileContent,
  getTree,
  listBranches,
  listCommits,
  listProjects,
  listRepositories,
  repoBase,
};
