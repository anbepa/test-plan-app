/** Consultas de solo lectura a GitHub: repositorios, ramas, árbol, archivos y comparaciones. */
import { http } from './_code-http';
import {
  CodeAgentError,
  commitCount,
  type CommitSummary,
  type ErrorLike,
  isReadableFile,
  LIMITS,
  releaseText,
  type RepoSource,
  type RepoVersion,
} from './_code-common';
import { savedReply, saveReply } from './_github-etags';
import type { FileChange } from './_hu-change-rules';

/** Copias de repos en memoria (`_repo-snapshot.ts`): archivo → texto. */
export interface Snapshots {
  peek(token: string, owner: string, repo: string, ref: string): Map<string, string> | null;
  getSnapshot(token: string, owner: string, repo: string, ref: string): Promise<Map<string, string>>;
}

/**
 * Índice de código (_code-index.ts) y copias de repos (_repo-snapshot.ts) usan zlib (solo Node):
 * los pasa _github-connection.ts en `services`. Sin ellos se lee archivo por archivo.
 */
const NO_SNAPSHOTS: Snapshots = {
  peek: () => null,
  getSnapshot: () => Promise.reject(new CodeAgentError(500, 'La copia del repositorio no está disponible.')),
};

/** Repositorio de GitHub (solo lo que se lee). */
export interface GithubRepo {
  name: string;
  default_branch?: string;
  archived?: boolean;
  disabled?: boolean;
}

/** Archivo de un commit o comparación de GitHub (solo lo que se lee). */
export interface GithubFile {
  filename: string;
  status?: string;
  previous_filename?: string;
}

export interface RepoSummary {
  id: string;
  name: string;
  defaultBranch: string;
  projectId: string;
}

export interface Comparison {
  commonCommit: string | undefined;
  aheadCount: number;
  behindCount: number;
  files: GithubFile[];
}

interface CompareResponse {
  merge_base_commit?: { sha?: string };
  ahead_by?: number;
  behind_by?: number;
  files?: GithubFile[];
}

const API = 'https://api.github.com';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_REPO_PAGES = 5; // sin filtro: los 500 repos con actividad más reciente
const MAX_SEARCH_REPOS = 100;
const MAX_BRANCH_PAGES = 10; // 1000 ramas
const MAX_COMPARE_FILE_PAGES = 4; // compare devuelve 300 archivos por página

/**
 * Consulta a la API de GitHub. `T` es la forma esperada del JSON (sin validar); con `raw` devuelve el
 * texto y con `allow404` devuelve null si no existe.
 */
async function githubRequest<T = unknown>(
  token: string,
  path: string,
  { raw = false, allow404 = false }: { raw?: boolean; allow404?: boolean } = {},
): Promise<T> {
  const known = savedReply(token, path, raw);
  const reuse = ({ body }: { body: string }) => (raw ? body : JSON.parse(body)) as T;
  if (known?.final) return reuse(known);
  const timeoutMs = Number(process.env['GITHUB_TIMEOUT_MS'] || DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await http.fetch(path.startsWith('http') ? path : `${API}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'test-plan-app-code-agent',
        ...(known ? { 'If-None-Match': known.etag } : {}),
      },
      signal: controller.signal,
    });

    if (response.status === 304 && known) {
      saveReply(token, path, raw, known);
      return reuse(known);
    }
    if (response.status === 404 && allow404) return null as T;
    if (!response.ok) {
      const body: { message?: unknown } = await response.json().catch(() => ({}));
      const detail = String(body.message || '');
      if (response.status === 401) throw new CodeAgentError(401, 'Token de GitHub inválido, vencido o revocado.');
      if (response.status === 403 && /saml|sso/i.test(detail)) {
        throw new CodeAgentError(
          403,
          'La organización exige SSO: autoriza el token para la organización en GitHub (Settings → Tokens → Configure SSO).',
        );
      }
      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(detail)))
      ) {
        // Con cupo restante, el freno es por velocidad: la hora de reinicio del cupo no aplica.
        limitedLog.push({ at: new Date().toISOString(), status: response.status, path, detail, headers: Object.fromEntries(['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-used', 'x-ratelimit-resource', 'x-ratelimit-reset', 'retry-after'].map((h) => [h, response.headers.get(h)])) });
        limitedLog.splice(0, limitedLog.length - 40);
        const slowedDown = Number(response.headers.get('x-ratelimit-remaining')) > 0;
        const reset = slowedDown ? 0 : Number(response.headers.get('x-ratelimit-reset'));
        const resetAt = reset ? reset * 1000 : null;
        const error = new CodeAgentError(
          429,
          `Se alcanzó el límite de consultas de GitHub. Se libera ${releaseText(resetAt)}.`,
        );
        error.resetAt = resetAt;
        throw error;
      }
      if (response.status === 403)
        throw new CodeAgentError(
          403,
          'El token de GitHub no tiene permiso para leer este repositorio (alcance "repo" / Contents: Read).',
        );
      if (response.status === 404)
        throw new CodeAgentError(
          404,
          'No se encontró el recurso en GitHub (organización, repositorio, rama o archivo), o el token no tiene acceso.',
        );
      if (response.status === 422) throw new CodeAgentError(422, detail || 'GitHub rechazó la consulta.');
      throw new CodeAgentError(502, 'No fue posible consultar GitHub en este momento.');
    }
    const body = await response.text();
    saveReply(token, path, raw, { etag: response.headers.get('etag'), body });
    if (raw) return body as T;
    const json = JSON.parse(body);
    if (path === '/user' && json && typeof json === 'object') {
      json.__scopes = response.headers.get('x-oauth-scopes');
      json.__classic = /^ghp_/.test(token);
    }
    return json as T;
  } catch (error) {
    if (error instanceof CodeAgentError) throw error;
    const message = (error as ErrorLike)?.message || String(error);
    if (message.includes('aborted')) throw new CodeAgentError(504, 'La consulta a GitHub excedió el tiempo de espera.');
    throw new CodeAgentError(502, 'Error de conexión con GitHub.');
  } finally {
    clearTimeout(timeoutId);
  }
}

async function paginate<T, P = T[]>(
  token: string,
  path: string,
  maxPages: number,
  pick: (data: P) => T[] | undefined = (data) => data as unknown as T[],
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const data = await githubRequest<P>(token, `${path}${sep}per_page=100&page=${page}`);
    const list = pick(data) || [];
    items.push(...list);
    if (list.length < 100) break;
  }
  return items;
}

/** TEMPORAL: últimas respuestas de límite. */
export const limitedLog: unknown[] = [];

const enc = encodeURIComponent;
const repoPath = (owner: string, repo: string) => `/repos/${enc(owner)}/${enc(repo)}`;
const toRepoPath = (path: unknown) => '/' + String(path || '').replace(/^\/+/, '');
const fromRepoPath = (path: unknown) => String(path || '').replace(/^\/+/, '');
const encodePath = (path: string) => fromRepoPath(path).split('/').map(enc).join('/');

/** Prefijos configurados ("NU0139001_SAF, NU0139001_X") en minúsculas. */
function parseFilter(repoFilter: unknown): string[] {
  return String(repoFilter || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}
const matchesFilter = (name: unknown, prefixes: string[]) =>
  !prefixes.length || prefixes.some((prefix) => String(name).toLowerCase().startsWith(prefix));

function changeTypeOf(status: unknown): string {
  switch (status) {
    case 'added':
      return 'add';
    case 'removed':
      return 'delete';
    case 'renamed':
      return 'rename';
    default:
      return 'edit';
  }
}

// ---------------------------------------------------------------------------
// Operaciones básicas
// ---------------------------------------------------------------------------

function githubSource(token: string, snapshots: Snapshots = NO_SNAPSHOTS): RepoSource {
  return {
    // Si el repo@versión ya se descargó completo (search_code), se lee de ahí sin consultar GitHub.
    content: (owner, repo, ref, path) => {
      const files = snapshots.peek(token, owner, repo, ref);
      const key = toRepoPath(path);
      return files && files.has(key)
        ? Promise.resolve(files.get(key) as string)
        : fetchFileContent(token, owner, repo, ref, path);
    },
    treeFiles: (owner, repo, commit) =>
      getTree(token, owner, repo, { version: commit }, '/').then((tree) => tree.files),
  };
}

async function fetchFileContent(
  token: string,
  owner: string,
  repo: string,
  ref: string,
  path: string,
): Promise<string> {
  const text = await githubRequest<unknown>(
    token,
    `${repoPath(owner, repo)}/contents/${encodePath(path)}?ref=${enc(ref)}`,
    { raw: true },
  );
  return typeof text === 'string' ? text : '';
}

async function listRepositories(token: string, owner: string, repoFilter: unknown): Promise<RepoSummary[]> {
  const prefixes = parseFilter(repoFilter);
  let repos: GithubRepo[] = [];
  // Con filtro: búsqueda por nombre (rápida aun en organizaciones con miles de repos).
  for (const prefix of prefixes) {
    const found = await paginate<GithubRepo, { items?: GithubRepo[] }>(
      token,
      `/search/repositories?q=${enc(`${prefix} in:name org:${owner}`)}`,
      3,
      (data) => data.items,
    ).catch((): GithubRepo[] => []);
    repos.push(...found);
    // Un filtro que es el nombre exacto de un repo se agrega aunque la búsqueda no lo indexe aún.
    if (!found.some((repo) => repo.name.toLowerCase() === prefix)) {
      const exact = await githubRequest<GithubRepo | null>(token, `${repoPath(owner, prefix)}`, {
        allow404: true,
      }).catch(() => null);
      if (exact) repos.push(exact);
    }
  }
  if (!prefixes.length || !repos.length) {
    // Sin filtro: en organizaciones con miles de repos se listan los de actividad más reciente;
    // el resto se encuentra con el buscador (searchRepositories).
    try {
      repos = await paginate<GithubRepo>(
        token,
        `/orgs/${enc(owner)}/repos?type=all&sort=pushed&direction=desc`,
        MAX_REPO_PAGES,
      );
    } catch (error) {
      if (!(error instanceof CodeAgentError) || error.status !== 404) throw error;
      repos = await paginate<GithubRepo>(
        token,
        `/users/${enc(owner)}/repos?type=all&sort=pushed&direction=desc`,
        MAX_REPO_PAGES,
      );
    }
  }
  const byName = new Map<string, RepoSummary>();
  for (const repo of repos) {
    if (repo.archived || repo.disabled || !matchesFilter(repo.name, prefixes)) continue;
    byName.set(repo.name, {
      id: repo.name,
      name: repo.name,
      defaultBranch: repo.default_branch || 'main',
      projectId: owner,
    });
  }
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/** Busca repositorios de la organización por nombre (para orgs con miles de repos). */
async function searchRepositories(token: string, owner: string, text: unknown): Promise<RepoSummary[]> {
  const term = String(text || '').trim();
  if (term.length < 2) throw new CodeAgentError(400, 'Escribe al menos 2 caracteres para buscar repositorios.');
  const data = await githubRequest<{ items?: GithubRepo[] }>(
    token,
    `/search/repositories?per_page=${MAX_SEARCH_REPOS}&q=${enc(`${term} in:name org:${owner}`)}`,
  );
  const found = (data.items || []).filter((repo) => !repo.archived && !repo.disabled);
  // Nombre exacto (o URL pegada) aunque la búsqueda no lo indexe.
  const exactName = term.replace(/^.*github\.com\/[^/]+\//i, '').replace(/[/?#].*$/, '');
  if (!found.some((repo) => repo.name.toLowerCase() === exactName.toLowerCase())) {
    const exact = await githubRequest<GithubRepo | null>(token, repoPath(owner, exactName), { allow404: true }).catch(
      () => null,
    );
    if (exact && !exact.archived) found.unshift(exact);
  }
  return found
    .map((repo) => ({ id: repo.name, name: repo.name, defaultBranch: repo.default_branch || 'main', projectId: owner }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function listBranches(
  token: string,
  owner: string,
  repo: string,
): Promise<{ name: string; commitId: string | undefined }[]> {
  const branches = await paginate<{ name: string; commit?: { sha?: string } }>(
    token,
    `${repoPath(owner, repo)}/branches`,
    MAX_BRANCH_PAGES,
  );
  return branches
    .map((branch) => ({ name: branch.name, commitId: branch.commit && branch.commit.sha }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Últimos commits de una rama (la principal si no se indica): quién cambió qué y cuándo. */
async function listCommits(
  token: string,
  owner: string,
  repo: string,
  branch: unknown,
  top: unknown,
): Promise<CommitSummary[]> {
  const params = [`per_page=${commitCount(top)}`, ...(branch ? [`sha=${enc(String(branch))}`] : [])];
  const commits = await githubRequest<GithubCommit[]>(token, `${repoPath(owner, repo)}/commits?${params.join('&')}`);
  return (commits || []).map((c) => ({
    id: String(c.sha || '').slice(0, 8),
    author: c.commit?.author?.name || c.author?.login || '',
    date: c.commit?.author?.date || '',
    message: String(c.commit?.message || '').split('\n')[0],
  }));
}

interface GithubCommit {
  sha?: string;
  author?: { login?: string } | null;
  commit?: { message?: string; author?: { name?: string; date?: string } | null };
}

async function getTree(
  token: string,
  owner: string,
  repo: string,
  ver: Pick<RepoVersion, 'version'>,
  scopePath: unknown,
): Promise<{ scopePath: string; totalFiles: number; readableFiles: number; truncated: boolean; files: string[] }> {
  const scope = scopePath && scopePath !== '/' ? toRepoPath(scopePath).replace(/\/+$/, '') : '/';
  const data = await githubRequest<{ tree?: { type?: string; path?: string }[]; truncated?: boolean }>(
    token,
    `${repoPath(owner, repo)}/git/trees/${enc(ver.version)}?recursive=1`,
  );
  const allFiles = (data.tree || [])
    .filter((item) => item.type === 'blob')
    .map((item) => toRepoPath(item.path))
    .filter((path) => scope === '/' || path.startsWith(`${scope}/`));
  const readable = allFiles.filter(isReadableFile);
  return {
    scopePath: scope,
    totalFiles: allFiles.length,
    readableFiles: readable.length,
    truncated: !!data.truncated || readable.length > LIMITS.maxTreeItems,
    files: readable.slice(0, LIMITS.maxTreeItems),
  };
}

/** compare base...head: ancestro común, commits propios y archivos cambiados (paginado). */
async function compare(token: string, owner: string, repo: string, base: string, head: string): Promise<Comparison> {
  const path = `${repoPath(owner, repo)}/compare/${enc(base)}...${enc(head)}`;
  const first = await githubRequest<CompareResponse>(token, `${path}?per_page=100&page=1`);
  const files = [...(first.files || [])];
  for (let page = 2; page <= MAX_COMPARE_FILE_PAGES && files.length === (page - 1) * 300; page++) {
    const next = await githubRequest<CompareResponse>(token, `${path}?per_page=100&page=${page}`).catch(() => null);
    if (!next || !(next.files || []).length) break;
    files.push(...(next.files as GithubFile[]));
  }
  return {
    commonCommit: first.merge_base_commit && first.merge_base_commit.sha,
    aheadCount: Number(first.ahead_by || 0),
    behindCount: Number(first.behind_by || 0),
    files,
  };
}

const fileChangesOf = (files: GithubFile[] | null | undefined): FileChange[] =>
  (files || []).map((file) => ({
    path: toRepoPath(file.filename),
    changeType: changeTypeOf(file.status),
    originalPath: file.previous_filename ? toRepoPath(file.previous_filename) : undefined,
  }));

async function branchTip(token: string, owner: string, repo: string, branch: string): Promise<string | null> {
  const data = await githubRequest<{ commit?: { sha: string } } | null>(
    token,
    `${repoPath(owner, repo)}/branches/${enc(branch)}`,
    { allow404: true },
  );
  return data && data.commit ? data.commit.sha : null;
}

async function getBranchDiff(token: string, owner: string, repo: string, baseBranch: string, branch: string) {
  const tip = await branchTip(token, owner, repo, branch);
  if (!tip) throw new CodeAgentError(404, `No existe la rama "${branch}" en ${repo}.`);
  const diff = await compare(token, owner, repo, baseBranch, tip);
  const all = fileChangesOf(diff.files);
  return {
    baseBranch,
    branch,
    commonCommit: diff.commonCommit || null,
    targetCommit: tip,
    aheadCount: diff.aheadCount,
    behindCount: diff.behindCount,
    totalChangedFiles: all.length,
    allChangesIncluded: diff.files.length < MAX_COMPARE_FILE_PAGES * 300,
    changes: all.filter((change) => isReadableFile(change.path)),
  };
}

export {
  branchTip,
  compare,
  enc,
  fetchFileContent,
  fileChangesOf,
  getBranchDiff,
  getTree,
  githubRequest,
  githubSource,
  listBranches,
  listCommits,
  listRepositories,
  matchesFilter,
  NO_SNAPSHOTS,
  parseFilter,
  repoPath,
  searchRepositories,
  toRepoPath,
};
