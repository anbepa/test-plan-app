/** Búsqueda de código en GitHub: en todo un aplicativo o dentro de un repositorio. */
import type { CodeIndexGateway } from '../../_core/ports';
import { cleanSearchTerms, matchingLines, rankMatches } from './_code-search';
import { CodeAgentError, type ErrorLike, isReadableFile, LIMITS, mapLimit, redactSecrets, type RepoVersion, type RouteBody } from './_code-common';
import type * as CodeIndex from './_code-index';
import {
  enc,
  fetchFileContent,
  githubRequest,
  listRepositories,
  matchesFilter,
  NO_SNAPSHOTS,
  type Snapshots,
  toRepoPath,
} from './_github-client';

/** Lo que usa la búsqueda del índice de código (`_code-index.ts`). */
export type CodeIndexService = Pick<typeof CodeIndex, 'searchIndex' | 'indexPlan' | 'indexRepo'>;

export interface AppMatch {
  repositoryName: string;
  branch: string;
  path: string;
  line: number;
  text: string;
}

interface CandidateFile {
  repo: string;
  path: string;
  branch: string;
}

interface CodeSearch {
  total_count?: number;
  items?: { path?: string; repository?: { name?: string; default_branch?: string } }[];
}

/**
 * Repos del aplicativo que el token del usuario puede ver (para filtrar el índice compartido).
 * En memoria por 10 min: una búsqueda de repos por usuario y aplicativo.
 */
const visibleCache = new Map<string, { at: number; repos: Set<string> }>();
async function visibleRepos(token: string, owner: string, prefixes: string[]): Promise<Set<string>> {
  const key = `${token.slice(-8)}|${owner}|${prefixes.join(',')}`;
  const hit = visibleCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.repos;
  const repos = new Set((await listRepositories(token, owner, prefixes.join(','))).map((repo) => repo.name));
  visibleCache.set(key, { at: Date.now(), repos });
  return repos;
}

/** Code search de GitHub en los repos del aplicativo (los que empiezan por los prefijos). */
async function searchApplication(
  token: string,
  owner: string,
  body: RouteBody,
  db: CodeIndexGateway | null,
  codeIndex: CodeIndexService | null,
) {
  const prefixes = (Array.isArray(body.repoPrefixes) ? body.repoPrefixes : []).map((item: unknown) => String(item).toLowerCase()).filter(Boolean).slice(0, 5);
  const terms = (Array.isArray(body.terms) ? body.terms : []).map((term: unknown) => String(term).trim()).filter((term) => term.length >= 3).slice(0, 4);
  if (!prefixes.length || !terms.length) throw new CodeAgentError(400, 'Indica prefijos de repositorio y términos (mín. 3 caracteres).');

  // 1) Índice de líneas de interés (sin límite ni lecturas a GitHub), solo de repos que el usuario puede ver.
  //    Si el índice no tiene repos de estos prefijos, se usa la búsqueda de GitHub.
  if (db && codeIndex) {
    try {
      const visible = await visibleRepos(token, owner, prefixes);
      const fromIndex = await codeIndex.searchIndex(db, owner, prefixes, terms, visible);
      if (fromIndex) return { totalCount: fromIndex.length, matches: fromIndex, limitedTerms: [], source: 'index' };
    } catch (error) {
      console.warn('[CODE_INDEX][SEARCH]', error && (error as ErrorLike)?.message);
    }
  }

  // 2) Búsqueda de código de GitHub. Un término que GitHub no dejó buscar NO es "sin coincidencias": se informa aparte.
  const limitedTerms: string[] = [];
  const results = await Promise.all(terms.map((term) => githubRequest<CodeSearch>(token,
    `/search/code?per_page=${LIMITS.maxAppSearchFiles}&q=${enc(`${term.includes(' ') ? `"${term}"` : term} org:${owner}`)}`)
    .catch((error: unknown): CodeSearch => {
      if (error instanceof CodeAgentError && error.status === 429) limitedTerms.push(term);
      return { items: [], total_count: 0 };
    })));

  const files = new Map<string, CandidateFile>();
  let totalCount = 0;
  for (const data of results) {
    totalCount += Number(data.total_count || 0);
    for (const item of data.items || []) {
      const repo = item.repository && item.repository.name;
      const path = toRepoPath(item.path);
      if (repo && matchesFilter(repo, prefixes) && isReadableFile(path) && !files.has(`${repo}|${path}`)) {
        files.set(`${repo}|${path}`, { repo, path, branch: (item.repository && item.repository.default_branch) || '' });
      }
    }
  }

  const matches = await linesFromFiles(token, owner, Array.from(files.values()).slice(0, LIMITS.maxAppSearchFiles), terms);
  return { totalCount, matches, limitedTerms, source: 'github' };
}

/**
 * Lee de GitHub (con el token del usuario: sin acceso, no ve nada) los archivos candidatos y devuelve
 * las líneas que contienen los términos, con 1 línea de contexto. Código productivo primero.
 */
async function linesFromFiles(token: string, owner: string, files: CandidateFile[], terms: string[]): Promise<AppMatch[]> {
  const matches: AppMatch[] = [];
  await mapLimit(files, 6, async (file) => {
    const content = await fetchFileContent(token, owner, file.repo, file.branch || 'HEAD', file.path).catch(() => '');
    matchingLines(content, terms).forEach((match) => matches.push({ repositoryName: file.repo, branch: file.branch || 'HEAD', path: file.path, ...match }));
  });
  return rankMatches(matches);
}

/**
 * search_code sobre una sola descarga del repo (en vez de leer archivo por archivo): busca en las rutas
 * pedidas o, si no vienen, en todo el repo. Hasta LIMITS.maxSearchMatches coincidencias.
 */
const MAX_SEARCH_PATHS = 5000;
async function searchInRepo(
  token: string,
  owner: string,
  repo: string,
  ver: RepoVersion,
  terms: unknown,
  paths: unknown,
  snapshots: Snapshots = NO_SNAPSHOTS,
) {
  const cleanTerms = cleanSearchTerms(terms);
  const files = await snapshots.getSnapshot(token, owner, repo, ver.version);
  const wanted = (Array.isArray(paths) ? paths : []).slice(0, MAX_SEARCH_PATHS).map(toRepoPath);
  const candidates = wanted.length ? wanted.filter((path) => files.has(path)) : Array.from(files.keys());
  const matches: { path: string; line: number; text: string }[] = [];
  for (const path of candidates) {
    const lines = redactSecrets(files.get(path) as string).split(/\r?\n/);
    for (let i = 0; i < lines.length && matches.length < LIMITS.maxSearchMatches; i++) {
      const lower = lines[i].toLowerCase();
      if (cleanTerms.some((term) => lower.includes(term))) matches.push({ path, line: i + 1, text: lines[i].trim().slice(0, 220) });
    }
    if (matches.length >= LIMITS.maxSearchMatches) break;
  }
  return { searchedFiles: candidates.length, matches };
}

export { searchApplication, searchInRepo };
