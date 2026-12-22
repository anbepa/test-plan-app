/** Búsqueda de código en GitHub: en todo un aplicativo o dentro de un repositorio. */
const { cleanSearchTerms, matchingLines, rankMatches } = require('./_code-search.js');
const { CodeAgentError, LIMITS, isReadableFile, redactSecrets, mapLimit } = require('./_code-common.js');
const {
  enc,
  fetchFileContent,
  githubRequest,
  listRepositories,
  matchesFilter,
  NO_SNAPSHOTS,
  toRepoPath,
} = require('./_github-client.js');

/**
 * Repos del aplicativo que el token del usuario puede ver (para filtrar el índice compartido).
 * En memoria por 10 min: una búsqueda de repos por usuario y aplicativo.
 */
const visibleCache = new Map();
async function visibleRepos(token, owner, prefixes) {
  const key = `${token.slice(-8)}|${owner}|${prefixes.join(',')}`;
  const hit = visibleCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.repos;
  const repos = new Set((await listRepositories(token, owner, prefixes.join(','))).map((repo) => repo.name));
  visibleCache.set(key, { at: Date.now(), repos });
  return repos;
}

/** Code search de GitHub en los repos del aplicativo (los que empiezan por los prefijos). */
async function searchApplication(token, owner, body, db, codeIndex) {
  const prefixes = (Array.isArray(body.repoPrefixes) ? body.repoPrefixes : []).map((item) => String(item).toLowerCase()).filter(Boolean).slice(0, 5);
  const terms = (Array.isArray(body.terms) ? body.terms : []).map((term) => String(term).trim()).filter((term) => term.length >= 3).slice(0, 4);
  if (!prefixes.length || !terms.length) throw new CodeAgentError(400, 'Indica prefijos de repositorio y términos (mín. 3 caracteres).');

  // 1) Índice de líneas de interés (sin límite ni lecturas a GitHub), solo de repos que el usuario puede ver.
  //    Si el índice no tiene repos de estos prefijos, se usa la búsqueda de GitHub.
  if (db && codeIndex) {
    try {
      const visible = await visibleRepos(token, owner, prefixes);
      const fromIndex = await codeIndex.searchIndex(db, owner, prefixes, terms, visible);
      if (fromIndex) return { totalCount: fromIndex.length, matches: fromIndex, limitedTerms: [], source: 'index' };
    } catch (error) {
      console.warn('[CODE_INDEX][SEARCH]', error && error.message);
    }
  }

  // 2) Búsqueda de código de GitHub. Un término que GitHub no dejó buscar NO es "sin coincidencias": se informa aparte.
  const limitedTerms = [];
  const results = await Promise.all(terms.map((term) => githubRequest(token,
    `/search/code?per_page=${LIMITS.maxAppSearchFiles}&q=${enc(`${term.includes(' ') ? `"${term}"` : term} org:${owner}`)}`)
    .catch((error) => {
      if (error instanceof CodeAgentError && error.status === 429) limitedTerms.push(term);
      return { items: [], total_count: 0 };
    })));

  const files = new Map();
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
async function linesFromFiles(token, owner, files, terms) {
  const matches = [];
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
async function searchInRepo(token, owner, repo, ver, terms, paths, snapshots = NO_SNAPSHOTS) {
  const cleanTerms = cleanSearchTerms(terms);
  const files = await snapshots.getSnapshot(token, owner, repo, ver.version);
  const wanted = (Array.isArray(paths) ? paths : []).slice(0, MAX_SEARCH_PATHS).map(toRepoPath);
  const candidates = wanted.length ? wanted.filter((path) => files.has(path)) : Array.from(files.keys());
  const matches = [];
  for (const path of candidates) {
    const lines = redactSecrets(files.get(path)).split(/\r?\n/);
    for (let i = 0; i < lines.length && matches.length < LIMITS.maxSearchMatches; i++) {
      const lower = lines[i].toLowerCase();
      if (cleanTerms.some((term) => lower.includes(term))) matches.push({ path, line: i + 1, text: lines[i].trim().slice(0, 220) });
    }
    if (matches.length >= LIMITS.maxSearchMatches) break;
  }
  return { searchedFiles: candidates.length, matches };
}

module.exports = { searchApplication, searchInRepo };
