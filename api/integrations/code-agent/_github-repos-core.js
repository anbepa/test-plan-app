/**
 * Núcleo del "Agente de exploración de código" sobre GitHub.
 *
 * Mismas rutas y mismas respuestas que _azure-repos-core.js, para que el
 * frontend (servicio, runner del agente y jueces) no distinga el origen:
 *   - "project"      = organización o usuario de GitHub (owner)
 *   - "repositoryId" = nombre del repositorio
 *   - rutas de archivo con "/" inicial (como Azure)
 *
 * La HU sigue viviendo en Azure Boards; su código en GitHub se encuentra por
 * el ID de la HU: PRs que lo mencionan (título, descripción o rama, incl.
 * "AB#<id>") y ramas con el ID en el nombre dentro de los repos del aplicativo.
 *
 * TODAS las operaciones son de SOLO LECTURA.
 */
const core = require('./_azure-repos-core.js');
const { CodeAgentError, requireString, normalizeBranch, resolveVersion } = core;
const {
  changeTypeOf,
  getBranchDiff,
  getTree,
  githubRequest,
  githubSource,
  listBranches,
  listRepositories,
  NO_SNAPSHOTS,
  parseFilter,
  searchRepositories,
} = require('./_github-client.js');
const { getWorkItemChanges, getWorkItemLinkedBranches, mentionsId } = require('./_github-hu-changes.js');
const { searchApplication, searchInRepo } = require('./_github-search.js');

// ---------------------------------------------------------------------------
// Router (mismas rutas que Azure)
// ---------------------------------------------------------------------------

/**
 * `services` = { codeIndex, snapshots } (ver NO_SNAPSHOTS). Sin `codeIndex` las rutas del índice
 * responden "El índice no está disponible." como si no hubiera BD.
 */
async function handleGithubRoute({ route, method, query, body, owner, repoFilter, token, db, azureLinks, services = {} }) {
  const q = query || {};
  const b = body || {};
  const snapshots = services.snapshots || NO_SNAPSHOTS;
  const codeIndex = services.codeIndex || null;
  const indexDb = codeIndex ? db : null;
  const source = githubSource(token, snapshots);
  const projectOf = (value) => String(value || '').trim() || owner;

  if (method === 'GET') {
    switch (route) {
      case 'projects':
        return [{ id: owner, name: owner }];
      case 'repositories':
        return q.search
          ? searchRepositories(token, projectOf(q.project), q.search)
          : listRepositories(token, projectOf(q.project), repoFilter);
      case 'branches':
        return listBranches(token, projectOf(q.project), requireString(q.repositoryId, 'repositoryId'));
      case 'work-item-links':
        return getWorkItemLinkedBranches(token, owner, repoFilter, q.workItemId);
      case 'work-item-changes':
        return getWorkItemChanges(token, owner, repoFilter, q.workItemId, azureLinks, snapshots);
      default:
        break;
    }
  }

  if (method === 'POST') {
    const project = projectOf(b.project);
    switch (route) {
      case 'tree':
        return getTree(token, project, requireString(b.repositoryId, 'repositoryId'), resolveVersion(b), b.scopePath);
      case 'files':
        return core.readFiles(source, project, requireString(b.repositoryId, 'repositoryId'), resolveVersion(b), b.files);
      case 'branch-diff':
        return getBranchDiff(token, project, requireString(b.repositoryId, 'repositoryId'), normalizeBranch(b.baseBranch), normalizeBranch(b.branch));
      case 'file-diff':
        return core.getFileDiff(source, project, requireString(b.repositoryId, 'repositoryId'), b);
      case 'app-search':
        return searchApplication(token, owner, b, indexDb, codeIndex);
      case 'index/plan': {
        // Repos del aplicativo (prefijos) que faltan o cambiaron en el índice.
        const prefixes = (Array.isArray(b.prefixes) ? b.prefixes : []).map(String).filter(Boolean).slice(0, 5);
        if (!prefixes.length) throw new CodeAgentError(400, 'Indica el prefijo de los repos del aplicativo.');
        if (!indexDb) throw new CodeAgentError(500, 'El índice no está disponible.');
        const repos = await listRepositories(token, owner, prefixes.join(','));
        return { ...(await codeIndex.indexPlan(indexDb, token, owner, prefixes, repos.map((repo) => repo.name))), repos: repos.length };
      }
      case 'index/refresh': {
        // Un repo por llamada (su rama principal) para no pasar los 60 s de Vercel.
        if (!indexDb) throw new CodeAgentError(500, 'El índice no está disponible.');
        return codeIndex.indexRepo(indexDb, token, owner, requireString(b.repo, 'repo'));
      }
      case 'search':
        return searchInRepo(token, project, requireString(b.repositoryId, 'repositoryId'), resolveVersion(b), b.terms, b.paths, snapshots);
      default:
        break;
    }
  }

  throw new CodeAgentError(404, 'Recurso del agente de código no encontrado.');
}

/** Valida token + owner (y que el filtro encuentre repos). Devuelve un resumen para la UI. */
async function validateGithubConnection(token, owner, repoFilter) {
  const user = await githubRequest(token, '/user');
  const scopes = user.__scopes;
  if (scopes !== undefined && scopes !== null && scopes.trim() === '' && user.__classic) {
    throw new CodeAgentError(400, 'El token no tiene alcances: créalo de nuevo marcando "repo" (y "read:org"), y autorízalo para la organización si usa SSO.');
  }
  const repos = await listRepositories(token, owner, repoFilter);
  return { login: user.login, repositories: repos.length, sample: repos.slice(0, 5).map((repo) => repo.name) };
}

/**
 * Acepta "cib-bancolombia", "https://github.com/cib-bancolombia" o la URL de un
 * repo: devuelve owner y, si vino un repo, lo usa como filtro.
 */
function parseOwnerInput(input) {
  const text = String(input || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const match = text.match(/github\.com[/:]([^/\s]+)(?:\/([^/\s?#]+))?/i);
  const owner = match ? match[1] : text.split('/')[0];
  const repo = match ? match[2] || '' : text.split('/')[1] || '';
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner || '')) {
    throw new CodeAgentError(400, 'Indica la organización o el usuario de GitHub (p. ej. cib-bancolombia) o la URL de un repositorio.');
  }
  return { owner, repo };
}

module.exports = {
  handleGithubRoute,
  validateGithubConnection,
  parseOwnerInput,
  // pruebas
  mentionsId,
  parseFilter,
  changeTypeOf,
};
