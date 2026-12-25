/**
 * Núcleo compartido del "Agente de exploración de código" sobre Azure Repos.
 *
 * Lo usa api/integrations/code-agent/[...path].ts, que corre igual en Vercel,
 * en local y en Docker (server/app.ts).
 *
 * El prefijo "_" evita que Vercel lo publique como función (límite de 12 funciones en plan Hobby).
 *
 * TODAS las operaciones son de SOLO LECTURA sobre Azure DevOps. Nunca se
 * escribe en repositorios ni en work items.
 */
import { getWorkItemChanges, getWorkItemDevelopmentLinks, getWorkItemLinkedBranches } from './_azure-hu-changes';
import {
  API_VERSION,
  type AzureChange,
  type AzureList,
  azureRepoGet,
  azureRepoPost,
  type AzureRepo,
  azureSource,
  buildBaseUrl,
  fetchFileContent,
  getTree,
  listBranches,
  listCommits,
  listProjects,
  listRepositories,
  repoBase,
} from './_azure-repos-client';
import {
  CodeAgentError,
  type ErrorLike,
  isReadableFile,
  LIMITS,
  normalizeBranch,
  normalizeRepoPath,
  redactSecrets,
  requireString,
  resolveVersion,
  type RepoSource,
  type RepoVersion,
  type RouteBody,
  type RouteQuery,
  stripHeads,
} from './_code-common';
import { cleanSearchTerms, matchingLines, rankMatches } from './_code-search';
import { getFileDiff } from './_code-diff';

/** Archivo pedido por el cliente (sin validar): ruta y rango de líneas opcional. */
interface FileRequest {
  path?: unknown;
  startLine?: unknown;
  endLine?: unknown;
}

/** Resultado de Azure Code Search (solo lo que se lee). */
interface CodeSearchResult {
  path: string;
  project: { id: string };
  repository: { id: string; name: string };
  versions?: { branchName?: string }[];
}

/**
 * Lee archivos (con rango de líneas opcional). El contenido se devuelve con
 * número de línea para que la IA pueda citar archivo:línea.
 */
async function readFiles(
  source: RepoSource,
  project: string,
  repositoryId: string,
  ver: RepoVersion,
  requests: unknown,
) {
  const list: (FileRequest | null | undefined)[] = Array.isArray(requests)
    ? requests.slice(0, LIMITS.maxFilesPerRead)
    : [];
  if (list.length === 0) throw new CodeAgentError(400, 'Debes indicar al menos un archivo.');

  return Promise.all(
    list.map(async (request) => {
      const path = normalizeRepoPath(request && request.path);
      if (!isReadableFile(path)) {
        return { path, error: 'Archivo no permitido (binario, generado o potencialmente con secretos).' };
      }

      try {
        const raw = await source.content(project, repositoryId, ver.version, path, ver.versionType);
        const lines = redactSecrets(raw).split(/\r?\n/);
        const startLine = Math.max(1, Number((request as FileRequest).startLine) || 1);
        const endLine = Math.min(lines.length, Number((request as FileRequest).endLine) || lines.length);

        let content = '';
        let lastLine = startLine - 1;
        for (let i = startLine - 1; i < endLine; i++) {
          const numbered = `${i + 1}| ${lines[i]}\n`;
          if (content.length + numbered.length > LIMITS.maxCharsPerFile) break;
          content += numbered;
          lastLine = i + 1;
        }

        return {
          path,
          totalLines: lines.length,
          startLine,
          endLine: lastLine,
          truncated: lastLine < endLine,
          content,
        };
      } catch (error) {
        return { path, error: (error as ErrorLike)?.message || 'No se pudo leer el archivo.' };
      }
    }),
  );
}

/**
 * Búsqueda en todo el aplicativo (Azure Code Search, rama por defecto de cada
 * repo): los repos cuyo nombre empieza por alguno de los prefijos. Sirve para
 * lo que no está en los cambios de la HU: qué significa un código o
 * parámetro, qué pantalla llama un endpoint, qué proceso genera un dato.
 * Devuelve las líneas que contienen los términos, con 1 línea de contexto.
 */
async function searchApplication(organization: string, pat: string, body: RouteBody) {
  const projectId = requireString(body.projectId, 'projectId');
  const prefixes: string[] = (Array.isArray(body.repoPrefixes) ? body.repoPrefixes : [])
    .map(String)
    .filter(Boolean)
    .slice(0, 5);
  const terms = (Array.isArray(body.terms) ? body.terms : [])
    .map((term: unknown) => String(term).trim())
    .filter((term) => term.length >= 3)
    .slice(0, 4);
  if (!prefixes.length || !terms.length)
    throw new CodeAgentError(400, 'Indica prefijos de repositorio y términos (mín. 3 caracteres).');

  const base = buildBaseUrl(organization);
  const [project, repos] = await Promise.all([
    azureRepoGet<{ name: string }>(
      `${base}/_apis/projects/${encodeURIComponent(projectId)}?api-version=${API_VERSION}`,
      pat,
    ),
    azureRepoGet<AzureList<AzureRepo>>(
      `${base}/${encodeURIComponent(projectId)}/_apis/git/repositories?api-version=${API_VERSION}`,
      pat,
    ),
  ]);
  const repoNames = (repos.value || [])
    .filter((repo) => !repo.isDisabled && prefixes.some((prefix) => repo.name.startsWith(prefix)))
    .map((repo) => repo.name);
  if (!repoNames.length) return { totalCount: 0, matches: [] };

  const searchUrl = `https://almsearch.dev.azure.com/${encodeURIComponent(organization)}/_apis/search/codesearchresults?api-version=${API_VERSION}`;
  type SearchPage = { count?: number; results?: CodeSearchResult[] };
  const results = await Promise.all(
    terms.map((term) =>
      azureRepoPost<SearchPage>(searchUrl, pat, {
        searchText: term.includes(' ') ? `"${term}"` : term,
        $top: LIMITS.maxAppSearchFiles,
        filters: { Project: [project.name], Repository: repoNames },
      }).catch((): SearchPage => ({ results: [] })),
    ),
  );

  const files = new Map<string, CodeSearchResult>();
  let totalCount = 0;
  results.forEach((data) => {
    totalCount += Number(data.count || 0);
    for (const item of data.results || []) {
      const key = `${item.repository && item.repository.id}|${item.path}`;
      if (!files.has(key) && isReadableFile(item.path)) files.set(key, item);
    }
  });

  const matches: { repositoryName: string; branch: string; path: string; line: number; text: string }[] = [];
  await Promise.all(
    Array.from(files.values())
      .slice(0, LIMITS.maxAppSearchFiles)
      .map(async (item) => {
        const branch = stripHeads((item.versions && item.versions[0] && item.versions[0].branchName) || '');
        const content = await fetchFileContent(
          organization,
          pat,
          item.project.id,
          item.repository.id,
          branch || 'trunk',
          item.path,
          'branch',
        ).catch(() => '');
        matchingLines(content, terms).forEach((match) =>
          matches.push({ repositoryName: item.repository.name, branch: branch || 'trunk', path: item.path, ...match }),
        );
      }),
  );
  return { totalCount, matches: rankMatches(matches) };
}

/** Búsqueda de texto (grep) sobre un conjunto acotado de archivos candidatos. */
async function searchInFiles(
  source: RepoSource,
  project: string,
  repositoryId: string,
  ver: RepoVersion,
  terms: unknown,
  paths: unknown,
) {
  const cleanTerms = cleanSearchTerms(terms);

  const candidates = (Array.isArray(paths) ? paths : [])
    .map((path: unknown) => normalizeRepoPath(path))
    .filter(isReadableFile)
    .slice(0, LIMITS.maxSearchFiles);

  const matches: { path: string; line: number; text: string }[] = [];
  let index = 0;

  async function worker() {
    while (index < candidates.length && matches.length < LIMITS.maxSearchMatches) {
      const path = candidates[index++];
      try {
        const lines = redactSecrets(
          await source.content(project, repositoryId, ver.version, path, ver.versionType),
        ).split(/\r?\n/);
        for (let i = 0; i < lines.length && matches.length < LIMITS.maxSearchMatches; i++) {
          const lower = lines[i].toLowerCase();
          if (cleanTerms.some((term) => lower.includes(term))) {
            matches.push({ path, line: i + 1, text: lines[i].trim().slice(0, 220) });
          }
        }
      } catch {
        // Un archivo ilegible no debe abortar la búsqueda completa.
      }
    }
  }

  await Promise.all(Array.from({ length: LIMITS.searchConcurrency }, worker));
  return { searchedFiles: candidates.length, matches };
}

/**
 * Cambios de la rama de la HU respecto a su rama base (merge-base / ancestro
 * común): exactamente lo que los desarrolladores han subido en la rama,
 * aunque hayan mezclado develop después.
 */
async function getBranchDiff(
  organization: string,
  pat: string,
  project: string,
  repositoryId: string,
  baseBranch: string,
  branch: string,
) {
  const url =
    `${repoBase(organization, project, repositoryId)}/diffs/commits` +
    `?baseVersion=${encodeURIComponent(baseBranch)}&baseVersionType=branch` +
    `&targetVersion=${encodeURIComponent(branch)}&targetVersionType=branch` +
    `&diffCommonCommit=true&$top=${LIMITS.maxBranchChanges}&api-version=${API_VERSION}`;
  const data = await azureRepoGet<{
    changes?: AzureChange[];
    commonCommit?: string;
    targetCommit?: string;
    aheadCount?: number;
    behindCount?: number;
    allChangesIncluded?: boolean;
  }>(url, pat);

  const fileChanges = (data.changes || []).filter(
    (change): change is AzureChange & { item: NonNullable<AzureChange['item']> } =>
      !!change.item && !change.item.isFolder && change.item.gitObjectType !== 'tree',
  );
  const changes = fileChanges
    .filter((change) => isReadableFile(change.item.path))
    .map((change) => ({
      path: change.item.path,
      changeType: String(change.changeType || 'edit').toLowerCase(),
      originalPath: change.originalPath || undefined,
    }));

  return {
    baseBranch,
    branch,
    commonCommit: data.commonCommit || null,
    targetCommit: data.targetCommit || null,
    aheadCount: Number(data.aheadCount || 0),
    behindCount: Number(data.behindCount || 0),
    totalChangedFiles: fileChanges.length,
    allChangesIncluded: data.allChangesIncluded !== false,
    changes,
  };
}

// ---------------------------------------------------------------------------
// Router común
// ---------------------------------------------------------------------------

/**
 * Ejecuta la ruta solicitada. El llamador ya autenticó al usuario y resolvió
 * su conexión de Azure DevOps (organization + PAT).
 *
 * Rutas:
 *   GET  projects
 *   GET  repositories?project=
 *   GET  branches?project=&repositoryId=
 *   GET  work-item-links?workItemId=
 *   GET  work-item-changes?workItemId=   (PRs/commits vinculados a la HU)
 *   POST tree        { project, repositoryId, branch | commit, scopePath? }
 *   POST files       { project, repositoryId, branch | commit, files: [{ path, startLine?, endLine? }] }
 *   POST search      { project, repositoryId, branch | commit, terms: [], paths: [] }
 *   POST branch-diff { project, repositoryId, baseBranch, branch }
 *   POST file-diff   { project, repositoryId, path, changeType, originalPath?, baseCommit, targetCommit }
 *   POST app-search { projectId, repoPrefixes: [], terms: [] }  (Code Search en los repos del aplicativo)
 */
export interface CodeAgentRoute {
  route: string;
  method: string;
  query?: RouteQuery | null;
  body?: RouteBody | null;
  organization: string;
  pat: string;
}

async function handleCodeAgentRoute({ route, method, query, body, organization, pat }: CodeAgentRoute) {
  const q: RouteQuery = query || {};
  const b: RouteBody = body || {};

  if (method === 'GET') {
    switch (route) {
      case 'projects':
        return listProjects(organization, pat);
      case 'repositories':
        return listRepositories(organization, pat, requireString(q.project, 'project'));
      case 'branches':
        return listBranches(
          organization,
          pat,
          requireString(q.project, 'project'),
          requireString(q.repositoryId, 'repositoryId'),
        );
      case 'commits':
        return listCommits(
          organization,
          pat,
          requireString(q.project, 'project'),
          requireString(q.repositoryId, 'repositoryId'),
          q.branch ? normalizeBranch(q.branch) : '',
          q.top,
        );
      case 'work-item-links':
        return getWorkItemLinkedBranches(organization, pat, q.workItemId);
      case 'work-item-changes':
        return getWorkItemChanges(organization, pat, q.workItemId);
      default:
        break;
    }
  }

  if (method === 'POST') {
    switch (route) {
      case 'tree':
        return getTree(
          organization,
          pat,
          requireString(b.project, 'project'),
          requireString(b.repositoryId, 'repositoryId'),
          resolveVersion(b),
          b.scopePath,
        );
      case 'files':
        return readFiles(
          azureSource(organization, pat),
          requireString(b.project, 'project'),
          requireString(b.repositoryId, 'repositoryId'),
          resolveVersion(b),
          b.files,
        );
      case 'branch-diff':
        return getBranchDiff(
          organization,
          pat,
          requireString(b.project, 'project'),
          requireString(b.repositoryId, 'repositoryId'),
          normalizeBranch(b.baseBranch),
          normalizeBranch(b.branch),
        );
      case 'file-diff':
        return getFileDiff(
          azureSource(organization, pat),
          requireString(b.project, 'project'),
          requireString(b.repositoryId, 'repositoryId'),
          b,
        );
      case 'app-search':
        return searchApplication(organization, pat, b);
      case 'search':
        return searchInFiles(
          azureSource(organization, pat),
          requireString(b.project, 'project'),
          requireString(b.repositoryId, 'repositoryId'),
          resolveVersion(b),
          b.terms,
          b.paths,
        );
      default:
        break;
    }
  }

  throw new CodeAgentError(404, 'Recurso del agente de código no encontrado.');
}

export {
  CodeAgentError,
  getWorkItemDevelopmentLinks,
  handleCodeAgentRoute,
  requireString,
  normalizeBranch,
  resolveVersion,
  getFileDiff,
  readFiles,
};
