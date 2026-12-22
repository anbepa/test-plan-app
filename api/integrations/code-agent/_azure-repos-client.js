/** Consultas de solo lectura a Azure Repos: proyectos, repositorios, ramas, árbol y archivos. */
const http = require('./_code-http.js');
const { CodeAgentError, isReadableFile, LIMITS, normalizeRepoPath } = require('./_code-common.js');

const API_VERSION = '7.1';
const DEFAULT_TIMEOUT_MS = 15000;

function buildBaseUrl(organization) {
  return `https://dev.azure.com/${encodeURIComponent(organization)}`;
}

function azureRepoGet(url, pat) {
  return azureRepoRequest(url, pat);
}

/** POST de solo lectura (p. ej. Code Search). */
function azureRepoPost(url, pat, body) {
  return azureRepoRequest(url, pat, body);
}

async function azureRepoRequest(url, pat, body) {
  const timeoutMs = Number(process.env.AZURE_DEVOPS_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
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

    const data = await response.json().catch(() => ({}));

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
    const message = error && error.message ? error.message : String(error);
    if (message.includes('aborted')) {
      throw new CodeAgentError(504, 'La consulta a Azure Repos excedió el tiempo de espera.');
    }
    throw new CodeAgentError(502, 'Error de conexión con Azure Repos.');
  } finally {
    clearTimeout(timeoutId);
  }
}

function versionQuery(version, versionType = 'branch') {
  return `versionDescriptor.version=${encodeURIComponent(version)}&versionDescriptor.versionType=${versionType}`;
}

function repoBase(organization, project, repositoryId) {
  return `${buildBaseUrl(organization)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repositoryId)}`;
}

/**
 * Acceso mínimo al repositorio que necesitan las funciones genéricas (diffs,
 * búsqueda, agrupación de cambios). Azure y GitHub implementan el mismo contrato.
 *   content(projectId, repositoryId, commit, path) -> texto del archivo en ese commit
 *   treeFiles(projectId, repositoryId, commit)     -> rutas legibles del árbol en ese commit
 */
function azureSource(organization, pat) {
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

async function listProjects(organization, pat) {
  const data = await azureRepoGet(`${buildBaseUrl(organization)}/_apis/projects?$top=500&api-version=${API_VERSION}`, pat);
  return (data.value || [])
    .map((project) => ({ id: project.id, name: project.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function listRepositories(organization, pat, project) {
  const data = await azureRepoGet(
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

async function listBranches(organization, pat, project, repositoryId) {
  const data = await azureRepoGet(
    `${repoBase(organization, project, repositoryId)}/refs?filter=heads/&$top=1000&api-version=${API_VERSION}`,
    pat
  );
  return (data.value || [])
    .map((ref) => ({ name: String(ref.name || '').replace(/^refs\/heads\//, ''), commitId: ref.objectId }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Árbol de archivos legibles de la rama (un solo llamado a Azure).
 * Devuelve solo rutas de código/texto, sin carpetas excluidas ni secretos.
 */
async function getTree(organization, pat, project, repositoryId, ver, scopePath) {
  const scope = normalizeRepoPath(scopePath);
  const url = `${repoBase(organization, project, repositoryId)}/items?scopePath=${encodeURIComponent(scope)}`
    + `&recursionLevel=Full&${versionQuery(ver.version, ver.versionType)}&api-version=${API_VERSION}`;
  const data = await azureRepoGet(url, pat);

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

async function fetchFileContent(organization, pat, project, repositoryId, version, path, versionType = 'branch') {
  const url = `${repoBase(organization, project, repositoryId)}/items?path=${encodeURIComponent(path)}`
    + `&includeContent=true&${versionQuery(version, versionType)}&api-version=${API_VERSION}`;
  const data = await azureRepoGet(url, pat);
  return typeof data.content === 'string' ? data.content : '';
}

module.exports = {
  API_VERSION,
  azureRepoGet,
  azureRepoPost,
  azureSource,
  buildBaseUrl,
  fetchFileContent,
  getTree,
  listBranches,
  listProjects,
  listRepositories,
  repoBase,
};
