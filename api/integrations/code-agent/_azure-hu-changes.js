/** Cambios de código de una HU en Azure: PR, commits y ramas enlazados en Azure Boards. */
const { API_VERSION, azureRepoGet, azureSource, buildBaseUrl } = require('./_azure-repos-client.js');
const { CodeAgentError, LIMITS, mapLimit, stripHeads } = require('./_code-common.js');
const {
  BASE_BRANCH_CANDIDATES,
  finalizeWorkItemChanges,
  foreignPrReason,
  isPromotionBranch,
  parseDevelopmentLinks,
  segmentFromClosestBase,
  workItemIdsInBranch,
} = require('./_hu-change-rules.js');

/**
 * Cambios de código de la HU, repartidos por repositorio (microservicio).
 *
 * Fuente principal: PRs y commits vinculados a la HU (Development en Azure
 * Boards); el merge de un PR trae TODOS sus commits. Se complementa con las
 * ramas de la HU (vinculadas o con el ID en el nombre) para detectar trabajo
 * sin PR o subido después del último PR.
 *
 * Reglas para no analizar código ajeno (verificadas con HUs reales):
 *  - PRs abandonados, promociones entre ramas de integración, PRs cuya rama
 *    nombra otra HU y PRs vinculados a muchas HUs (lotes de integración).
 *  - Un mismo cambio integrado en varias ramas (release/current, current,
 *    trunk, ramas "-on-trunk") se analiza una sola vez, en la rama de
 *    desarrollo preferida; las demás se informan como "también en", salvo
 *    que traigan líneas propias adicionales (se analiza solo lo adicional).
 *  - Cada PR/commit de la HU se compara contra su propio padre: los cambios
 *    de otras HUs integrados entre dos PRs de la HU no se le atribuyen.
 *  - Las ramas sin commits propios se informan, no se analizan.
 */
async function getWorkItemChanges(organization, pat, workItemId) {
  const id = Number(workItemId);
  if (!Number.isInteger(id) || id <= 0) throw new CodeAgentError(400, 'ID de HU inválido.');

  const base = buildBaseUrl(organization);
  const workItem = await azureRepoGet(`${base}/_apis/wit/workitems/${id}?$expand=relations&api-version=${API_VERSION}`, pat);
  const links = parseDevelopmentLinks(workItem.relations);

  const repoApi = (ref, path) => `${base}/${ref.projectId}/_apis/git/repositories/${ref.repositoryId}${path ? `/${path}` : ''}`
    + `${path.includes('?') ? '&' : '?'}api-version=${API_VERSION}`;
  const listRepos = (projectId) => azureRepoGet(`${base}/${projectId}/_apis/git/repositories?api-version=${API_VERSION}`, pat)
    .then((data) => data.value || []).catch(() => []);
  const get = (ref, path) => azureRepoGet(repoApi(ref, path), pat);
  const getCommit = (ref, sha) => get(ref, `commits/${sha}?changeCount=500`);
  const diffCommits = (ref, baseVersion, baseType, targetVersion, targetType) => get(ref, 'diffs/commits'
    + `?baseVersion=${encodeURIComponent(baseVersion)}&baseVersionType=${baseType}`
    + `&targetVersion=${encodeURIComponent(targetVersion)}&targetVersionType=${targetType}`
    + `&diffCommonCommit=true&$top=${LIMITS.maxBranchChanges}`);

  const repoNames = new Map();
  const repoName = async (ref) => {
    if (!repoNames.has(ref.repositoryId)) {
      repoNames.set(ref.repositoryId, get(ref, '').then((repo) => repo.name || ref.repositoryId).catch(() => ref.repositoryId));
    }
    return repoNames.get(ref.repositoryId);
  };

  const segments = [];
  const omitted = [];
  const coveredCommits = new Set();

  // 1) PRs vinculados: se descartan los ajenos antes de pedir sus cambios.
  await mapLimit(links.prs, 6, async (ref) => {
    try {
      const pr = await get(ref, `pullrequests/${ref.prId}`);
      if (pr.lastMergeCommit && pr.lastMergeCommit.commitId) coveredCommits.add(pr.lastMergeCommit.commitId);
      const info = {
        id: Number(ref.prId),
        title: String(pr.title || '').slice(0, 160),
        status: pr.status,
        sourceBranch: stripHeads(pr.sourceRefName),
        targetBranch: stripHeads(pr.targetRefName),
      };
      const name = (pr.repository && pr.repository.name) || await repoName(ref);
      repoNames.set(ref.repositoryId, Promise.resolve(name));

      const linkedWorkItems = await get(ref, `pullRequests/${ref.prId}/workitems`)
        .then((data) => (data.value || []).length).catch(() => 1);
      const reason = foreignPrReason(info, linkedWorkItems, id);
      if (reason) {
        omitted.push({ repositoryName: name, prId: info.id, title: info.title, reason });
        return;
      }

      const common = { ...ref, repositoryName: name, pr: info, kind: 'pr', targetBranch: info.targetBranch, sourceTip: pr.lastMergeSourceCommit && pr.lastMergeSourceCommit.commitId };
      const rebased = (pr.completionOptions && pr.completionOptions.mergeStrategy) === 'rebase';
      if (pr.status === 'completed' && pr.lastMergeCommit && !rebased) {
        // Merge/squash: el commit de merge contra su primer padre = todo lo que aportó el PR.
        const commit = await getCommit(ref, pr.lastMergeCommit.commitId);
        segments.push({
          ...common, date: pr.closedDate || (commit.committer && commit.committer.date),
          baseCommit: (commit.parents || [])[0], targetCommit: pr.lastMergeCommit.commitId, files: fileChangesOf(commit.changes),
        });
      } else if ((pr.status === 'active' || pr.status === 'completed') && pr.lastMergeSourceCommit && pr.lastMergeTargetCommit) {
        // Activo o completado con rebase: todos los commits de la rama origen desde el ancestro común.
        const diff = await diffCommits(ref, pr.lastMergeTargetCommit.commitId, 'commit', pr.lastMergeSourceCommit.commitId, 'commit');
        segments.push({
          ...common, date: pr.closedDate || pr.creationDate,
          baseCommit: diff.commonCommit, targetCommit: pr.lastMergeSourceCommit.commitId, files: fileChangesOf(diff.changes),
        });
      }
    } catch (error) {
      console.warn('[CODE_AGENT][WORK_ITEM_CHANGES] PR omitido:', ref.prId, error && error.message);
    }
  });

  // 2) Commits vinculados que no son el merge de un PR ya revisado (aceptado o descartado).
  await mapLimit(links.commits.filter((ref) => !coveredCommits.has(ref.sha)), 6, async (ref) => {
    try {
      const commit = await getCommit(ref, ref.sha);
      segments.push({
        ...ref, repositoryName: await repoName(ref), pr: null, kind: 'commits', targetBranch: '(commits vinculados)',
        date: commit.committer && commit.committer.date, baseCommit: (commit.parents || [])[0], targetCommit: ref.sha,
        comment: String(commit.comment || '').split('\n')[0].slice(0, 160),
        files: fileChangesOf(commit.changes),
      });
    } catch (error) {
      console.warn('[CODE_AGENT][WORK_ITEM_CHANGES] commit omitido:', ref.sha, error && error.message);
    }
  });

  // 3) Ramas de la HU: vinculadas, con el ID en el nombre y origen de los PRs aceptados.
  const emptyBranches = [];
  const branches = await collectHuBranches(links.branches, segments, id, get, repoName, listRepos);
  await mapLimit(branches, 6, async (branch) => {
    try {
      const segment = await branchSegment(branch, segments, get, diffCommits);
      if (segment.empty) {
        if (branch.reportIfEmpty) emptyBranches.push({ repositoryName: await repoName(branch), branch: branch.branch, reason: segment.empty });
        return;
      }
      if (segment.files) segments.push({ ...branch, ...segment, repositoryName: await repoName(branch) });
    } catch (error) {
      console.warn('[CODE_AGENT][WORK_ITEM_CHANGES] rama omitida:', branch.branch, error && error.message);
    }
  });

  return finalizeWorkItemChanges(azureSource(organization, pat), id, segments, omitted, emptyBranches);
}

function fileChangesOf(changes) {
  return (changes || [])
    .filter((change) => change.item && !change.item.isFolder && change.item.gitObjectType !== 'tree')
    .map((change) => ({ path: change.item.path, changeType: String(change.changeType || 'edit').toLowerCase() }));
}

/**
 * Ramas a revisar: las vinculadas, las que llevan el ID de la HU en repos del
 * mismo aplicativo (prefijo del nombre del repo, p. ej. "NU0139001_") y las de
 * origen de los PRs aceptados (para trabajo subido después del PR).
 */
async function collectHuBranches(linkedBranches, segments, workItemId, get, repoName, listRepos) {
  const branches = new Map();
  const add = (ref, branch, reportIfEmpty) => {
    if (isPromotionBranch(branch)) return;
    const key = `${ref.repositoryId}|${branch}`;
    const existing = branches.get(key);
    if (existing) existing.reportIfEmpty = existing.reportIfEmpty || reportIfEmpty;
    else branches.set(key, { projectId: ref.projectId, repositoryId: ref.repositoryId, branch, reportIfEmpty });
  };
  linkedBranches.forEach((ref) => add(ref, ref.branch, true));
  segments.filter((item) => item.pr).forEach((item) => add(item, item.pr.sourceBranch, false));

  // Búsqueda por nombre, acotada a los repos del aplicativo de la HU.
  const knownRefs = [...linkedBranches, ...segments];
  const prefixes = new Set((await Promise.all(knownRefs.map((ref) => repoName(ref))))
    .map((name) => (String(name).match(/^([A-Za-z0-9]+)_/) || [])[1]).filter(Boolean));
  const projectIds = Array.from(new Set(knownRefs.map((ref) => ref.projectId)));
  if (prefixes.size) {
    for (const projectId of projectIds) {
      const repos = await listRepos(projectId);
      const candidates = repos.filter((repo) => !repo.isDisabled && Array.from(prefixes).some((prefix) => repo.name.startsWith(`${prefix}_`)));
      await mapLimit(candidates, 8, async (repo) => {
        const ref = { projectId, repositoryId: repo.id };
        const refs = await get(ref, `refs?filter=heads/&filterContains=${workItemId}`).catch(() => ({ value: [] }));
        for (const item of refs.value || []) {
          const branch = stripHeads(item.name);
          if (workItemIdsInBranch(branch).includes(workItemId)) add(ref, branch, true);
        }
      });
    }
  }
  return Array.from(branches.values());
}

/**
 * Cambios de una rama de la HU que no llegaron por un PR aceptado.
 * Devuelve { empty: motivo } si no aporta nada, o un segmento con sus archivos.
 */
async function branchSegment(branch, segments, get, diffCommits) {
  const encoded = encodeURIComponent(branch.branch);
  const tip = await get(branch, `stats/branches?name=${encoded}`).then((stats) => stats.commit && stats.commit.commitId).catch(() => null);
  if (!tip) return { empty: 'la rama ya no existe' };

  const ownPrs = segments.filter((item) => item.pr && item.repositoryId === branch.repositoryId && item.pr.sourceBranch === branch.branch);
  let baseBranch;
  if (ownPrs.length) {
    // Si la rama se reutilizó luego para otra HU, lo posterior no es de esta HU.
    const prs = await get(branch, `pullrequests?searchCriteria.sourceRefName=refs/heads/${encoded}&searchCriteria.status=all&$top=100`)
      .then((data) => data.value || []).catch(() => []);
    // El trabajo de un PR abandonado se descartó: si la punta de la rama es ese trabajo, no hay nada nuevo.
    if (prs.some((pr) => pr.status === 'abandoned' && pr.lastMergeSourceCommit && pr.lastMergeSourceCommit.commitId === tip)) {
      return { empty: 'solo tiene los commits de un PR abandonado' };
    }
    const all = prs.filter((pr) => pr.status !== 'abandoned');
    all.sort((a, b) => String(b.creationDate).localeCompare(String(a.creationDate)));
    const latest = all[0];
    if (latest && !ownPrs.some((item) => item.pr.id === latest.pullRequestId)) return { empty: 'rama reutilizada después por otra HU' };
    const latestSource = latest ? latest.lastMergeSourceCommit && latest.lastMergeSourceCommit.commitId : null;
    if (!latest || tip === latestSource) return { empty: 'sin commits después del último PR' };
    baseBranch = stripHeads(latest.targetRefName);
  }

  // Commits propios de la rama frente a su rama base (desde el ancestro común). Sin PR que la indique, la base es
  // la rama de integración más cercana (menos commits por delante): una rama desactualizada como base atribuiría
  // a la HU todo lo integrado después.
  const candidates = (baseBranch ? [baseBranch] : BASE_BRANCH_CANDIDATES).filter((candidate) => candidate !== branch.branch);
  const diffs = (await Promise.all(candidates.map((candidate) => diffCommits(branch, candidate, 'branch', tip, 'commit')
    .then((diff) => ({ candidate, diff }), () => null)))).filter(Boolean);
  return segmentFromClosestBase(branch, tip, diffs, (diff) => fileChangesOf(diff.changes));
}

/**
 * Ramas vinculadas a una HU (Development → Branch en Azure Boards).
 * Formato de la relación: vstfs:///Git/Ref/{projectId}%2F{repoId}%2FGB{rama}
 */
async function getWorkItemLinkedBranches(organization, pat, workItemId) {
  const id = Number(workItemId);
  if (!Number.isInteger(id) || id <= 0) throw new CodeAgentError(400, 'ID de HU inválido.');

  const data = await azureRepoGet(
    `${buildBaseUrl(organization)}/_apis/wit/workitems/${id}?$expand=relations&api-version=${API_VERSION}`,
    pat
  );

  const links = [];
  for (const relation of data.relations || []) {
    const url = String(relation.url || '');
    if (relation.rel !== 'ArtifactLink' || !url.startsWith('vstfs:///Git/Ref/')) continue;

    const decoded = decodeURIComponent(url.slice('vstfs:///Git/Ref/'.length));
    const [projectId, repositoryId, ...rest] = decoded.split('/');
    const refName = rest.join('/');
    if (!projectId || !repositoryId || !refName.startsWith('GB')) continue;

    links.push({ projectId, repositoryId, branch: refName.slice(2) });
  }
  return links;
}

/**
 * Enlaces de desarrollo de la HU en Azure Boards con el NOMBRE de cada repositorio (aunque el repo
 * esté deshabilitado porque se migró a GitHub): sirven para leer los mismos commits en GitHub por su SHA.
 */
async function getWorkItemDevelopmentLinks(organization, pat, workItemId) {
  const id = Number(workItemId);
  if (!Number.isInteger(id) || id <= 0) return { commits: [], branches: [], prs: 0 };
  const base = buildBaseUrl(organization);
  const workItem = await azureRepoGet(`${base}/_apis/wit/workitems/${id}?$expand=relations&api-version=${API_VERSION}`, pat);
  const links = parseDevelopmentLinks(workItem.relations);
  if (!links.commits.length && !links.branches.length && !links.prs.length) return { commits: [], branches: [], prs: 0 };
  const repos = await azureRepoGet(`${base}/_apis/git/repositories?includeHidden=true&api-version=${API_VERSION}`, pat)
    .then((data) => data.value || []).catch(() => []);
  const names = new Map(repos.map((repo) => [String(repo.id).toLowerCase(), repo.name]));
  const nameOf = (ref) => names.get(String(ref.repositoryId).toLowerCase()) || null;
  return {
    commits: links.commits.map((c) => ({ repositoryName: nameOf(c), sha: c.sha })).filter((c) => c.repositoryName),
    branches: links.branches.map((b) => ({ repositoryName: nameOf(b), branch: b.branch })).filter((b) => b.repositoryName),
    prs: links.prs.length,
  };
}

module.exports = { getWorkItemChanges, getWorkItemDevelopmentLinks, getWorkItemLinkedBranches };
