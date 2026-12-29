/** Cambios de código de una HU en GitHub: PR, ramas y commits que la mencionan. */
import { CodeAgentError, type ErrorLike, mapLimit, releaseText, truthy } from './_code-common';
import {
  branchTip,
  compare,
  type Comparison,
  enc,
  fileChangesOf,
  type GithubFile,
  githubRequest,
  githubSource,
  listBranches,
  listRepositories,
  matchesFilter,
  NO_SNAPSHOTS,
  parseFilter,
  repoPath,
  type Snapshots,
} from './_github-client';
import {
  BASE_BRANCH_CANDIDATES,
  type BranchSegment,
  type ChangeGroup,
  type ChangeSegment,
  type EmptyBranch,
  finalizeWorkItemChanges,
  foreignPrReason,
  isPromotionBranch,
  type OmittedPr,
  type PrInfo,
  segmentFromClosestBase,
  type WorkItemChanges,
  workItemIdsInBranch,
} from './_hu-change-rules';

/** PR de GitHub (solo lo que se lee). */
interface GithubPull {
  number: number;
  title?: string;
  body?: string | null;
  state?: string;
  merged_at?: string | null;
  closed_at?: string | null;
  created_at?: string;
  merge_commit_sha?: string | null;
  head?: { ref?: string; sha?: string };
  base?: { ref?: string; sha?: string; repo?: { name?: string } };
}

interface PrRef {
  repo: string;
  number: number;
}

/** Rama de la HU encontrada por su nombre. */
interface HuBranch {
  projectId: string;
  repositoryId: string;
  branch: string;
  tip?: string;
}

/** Commits de la HU enlazados en Azure Boards (ver `getWorkItemDevelopmentLinks`). */
export interface AzureLinks {
  commits?: { repositoryName: string; sha: string }[];
}

const MAX_HU_PRS = 30;
const MAX_HU_REPOS = 40;

// ---------------------------------------------------------------------------
// Código de la HU (por el ID de la HU de Azure Boards)
// ---------------------------------------------------------------------------

/** El ID aparece como número suelto (no dentro de otro número): "HU7743787", "AB#7743787", "7743787". */
function mentionsId(text: unknown, id: number): boolean {
  return new RegExp(`(^|\\D)${id}(?!\\d)`).test(String(text || ''));
}

/** PRs de la organización que mencionan la HU en título, descripción o rama. */
interface IssueSearch {
  items?: { repository_url?: string; title?: string; body?: string | null; number: number; pull_request?: unknown }[];
}

async function findHuPullRequests(
  token: string,
  owner: string,
  id: number,
  prefixes: string[],
  onError: (error: unknown) => void = () => undefined,
): Promise<PrRef[]> {
  const queries = [`${id} org:${owner} is:pr`, `AB#${id} org:${owner} is:pr`];
  const found = new Map<string, PrRef>();
  const replies = await Promise.all(
    queries.map((query) =>
      githubRequest<IssueSearch>(token, `/search/issues?per_page=50&q=${enc(query)}`).catch(
        (error: unknown): IssueSearch => {
          onError(error);
          return { items: [] };
        },
      ),
    ),
  );
  for (const item of replies.flatMap((reply) => reply.items || [])) {
    const repo = String(item.repository_url || '')
      .split('/')
      .pop();
    if (!repo || !matchesFilter(repo, prefixes)) continue;
    if (!mentionsId(`${item.title} ${item.body || ''}`, id) && !item.pull_request) continue;
    found.set(`${repo}#${item.number}`, { repo, number: item.number });
  }
  return Array.from(found.values()).slice(0, MAX_HU_PRS);
}

async function getWorkItemChanges(
  token: string,
  owner: string,
  repoFilter: unknown,
  workItemId: unknown,
  /** Puede llegar aún en camino: solo se necesita al final y mientras tanto se avanza con GitHub. */
  azureLinks: AzureLinks | null | Promise<AzureLinks | null> = null,
  snapshots: Snapshots = NO_SNAPSHOTS,
): Promise<WorkItemChanges> {
  const id = Number(workItemId);
  if (!Number.isInteger(id) || id <= 0) throw new CodeAgentError(400, 'ID de HU inválido.');
  const prefixes = parseFilter(repoFilter);
  const source = githubSource(token, snapshots);

  const segments: ChangeSegment[] = [];
  const omitted: OmittedPr[] = [];
  const emptyBranches: EmptyBranch[] = [];
  // Un límite de GitHub no es "la HU no tiene código": se recuerda para avisarlo.
  const limits: number[] = [];
  let authFailed = false;
  const noteLimit = (error: unknown) => {
    if (error instanceof CodeAgentError && error.status === 429) limits.push(error.resetAt || 0);
    if (error instanceof CodeAgentError && (error.status === 401 || error.status === 403)) authFailed = true;
  };

  // 1) PRs que mencionan la HU (búsqueda) y ramas con el ID de la HU en los repos del aplicativo.
  const [mentioned, appRepos] = await Promise.all([
    findHuPullRequests(token, owner, id, prefixes, noteLimit),
    prefixes.length
      ? listRepositories(token, owner, repoFilter).catch((error: unknown) => {
          noteLimit(error);
          return [];
        })
      : [],
  ]);
  const prRefs = new Map(mentioned.map((ref) => [`${ref.repo}#${ref.number}`, ref]));
  const pulls = new Map<string, Promise<GithubPull | null>>();
  const loadPull = async (ref: PrRef): Promise<GithubPull | null> => {
    const key = `${ref.repo}#${ref.number}`;
    if (!pulls.has(key)) {
      pulls.set(
        key,
        githubRequest<GithubPull>(token, `${repoPath(owner, ref.repo)}/pulls/${ref.number}`).catch((error: unknown) => {
          noteLimit(error);
          return null;
        }),
      );
    }
    return pulls.get(key)!;
  };
  await mapLimit(Array.from(prRefs.values()), 6, loadPull);

  const repos = new Set(Array.from(prRefs.values()).map((ref) => ref.repo));
  appRepos.forEach((repo) => repos.add(repo.name));
  const branches: HuBranch[] = [];
  await mapLimit(Array.from(repos).slice(0, MAX_HU_REPOS), 6, async (repo) => {
    const list = await listBranches(token, owner, repo).catch((error: unknown) => {
      noteLimit(error);
      return [];
    });
    for (const branch of list) {
      if (workItemIdsInBranch(branch.name).includes(id) && !isPromotionBranch(branch.name)) {
        branches.push({ projectId: owner, repositoryId: repo, branch: branch.name, tip: branch.commitId });
      }
    }
  });

  // 2) Todos los PRs de las ramas de la HU (aunque no mencionen el ID ni la rama exista aún).
  const huBranches = new Map<string, { repo: string; branch: string }>();
  branches.forEach((branch) =>
    huBranches.set(`${branch.repositoryId}|${branch.branch}`, { repo: branch.repositoryId, branch: branch.branch }),
  );
  for (const pull of await Promise.all(Array.from(pulls.values()))) {
    const ref = pull && pull.head && pull.head.ref;
    const repo = pull && pull.base && pull.base.repo && pull.base.repo.name;
    if (ref && repo && workItemIdsInBranch(ref).includes(id)) huBranches.set(`${repo}|${ref}`, { repo, branch: ref });
  }
  await mapLimit(Array.from(huBranches.values()), 6, async ({ repo, branch }) => {
    const list = await githubRequest<GithubPull[]>(
      token,
      `${repoPath(owner, repo)}/pulls?state=all&per_page=50&head=${enc(`${owner}:${branch}`)}`,
    ).catch((error: unknown) => {
      noteLimit(error);
      return [];
    });
    for (const pull of Array.isArray(list) ? list : []) {
      const key = `${repo}#${pull.number}`;
      if (!prRefs.has(key) && prRefs.size < MAX_HU_PRS) {
        prRefs.set(key, { repo, number: pull.number });
        await loadPull({ repo, number: pull.number });
      }
    }
  });

  // 3) Cada PR: todo lo que aportó, desde el ancestro común con su rama destino.
  await mapLimit(Array.from(prRefs.values()), 6, async (ref) => {
    try {
      const pr = await loadPull(ref);
      if (!pr) return;
      const info: PrInfo = {
        id: pr.number,
        title: String(pr.title || '').slice(0, 160),
        status: pr.merged_at ? 'completed' : pr.state === 'open' ? 'active' : 'abandoned',
        sourceBranch: (pr.head && pr.head.ref) as string,
        targetBranch: (pr.base && pr.base.ref) as string,
        ...(pr.merged_at && pr.merge_commit_sha ? { mergeCommit: pr.merge_commit_sha } : {}),
      };
      const otherIds = (String(pr.title || '') + ' ' + String(pr.body || '')).match(/(?:^|\D)(\d{6,8})(?!\d)/g) || [];
      const linkedWorkItems = Math.max(1, new Set(otherIds.map((item) => item.replace(/\D/g, ''))).size);
      const reason =
        foreignPrReason(info, linkedWorkItems, id) ||
        (!mentionsId(`${pr.title} ${pr.body || ''} ${info.sourceBranch}`, id) ? 'el PR no menciona la HU' : null);
      if (reason) {
        omitted.push({ repositoryName: ref.repo, prId: info.id, title: info.title, reason });
        return;
      }
      const head = (pr.head && pr.head.sha) as string;
      const diff = await compare(token, owner, ref.repo, (pr.base as { sha: string }).sha, head);
      segments.push({
        projectId: owner,
        repositoryId: ref.repo,
        repositoryName: ref.repo,
        pr: info,
        kind: 'pr',
        targetBranch: info.targetBranch,
        sourceTip: head,
        date: pr.merged_at || pr.closed_at || pr.created_at,
        baseCommit: diff.commonCommit,
        targetCommit: head,
        files: fileChangesOf(diff.files),
      });
    } catch (error) {
      noteLimit(error);
      console.warn(
        '[CODE_AGENT][GITHUB][WORK_ITEM_CHANGES] PR omitido:',
        ref.repo,
        ref.number,
        error && (error as ErrorLike)?.message,
      );
    }
  });

  // 3b) Commits enlazados a la HU en Azure Boards (el código se migró a GitHub y conserva los SHA):
  //     se leen en el repo de GitHub con el mismo nombre. Es la evidencia más precisa cuando el PR
  //     se hizo en Azure Repos y no existe en GitHub.
  const linkedCommits = ((await azureLinks)?.commits || [])
    .filter((c) => matchesFilter(c.repositoryName, prefixes) || !prefixes.length)
    .filter((c) => !segments.some((sg) => sg.targetCommit === c.sha));
  await mapLimit(linkedCommits.slice(0, MAX_HU_PRS * 2), 6, async (ref) => {
    try {
      const commit = await githubRequest<{
        parents?: { sha: string }[];
        commit?: { message?: string; committer?: { date?: string } };
        files?: GithubFile[];
      } | null>(token, `${repoPath(owner, ref.repositoryName)}/commits/${ref.sha}`);
      const parent = ((commit && commit.parents) || [])[0];
      if (!commit || !parent) return;
      segments.push({
        projectId: owner,
        repositoryId: ref.repositoryName,
        repositoryName: ref.repositoryName,
        pr: null,
        kind: 'commits',
        targetBranch: '(commits vinculados en Azure Boards)',
        date: commit.commit && commit.commit.committer && commit.commit.committer.date,
        baseCommit: parent.sha,
        targetCommit: ref.sha,
        comment: String((commit.commit && commit.commit.message) || '')
          .split('\n')[0]
          .slice(0, 160),
        files: fileChangesOf(commit.files),
      });
    } catch (error) {
      noteLimit(error);
      emptyBranches.push({
        repositoryName: ref.repositoryName,
        branch: ref.sha.slice(0, 10),
        reason: `commit de Azure Boards no leído en GitHub (${owner}/${ref.repositoryName}): ${String((error && (error as ErrorLike)?.message) || 'error').slice(0, 120)}`,
      });
    }
  });

  // 4) Ramas de la HU con commits que no llegaron por un PR.
  await mapLimit(branches, 6, async (branch) => {
    try {
      const segment = await branchSegment(token, owner, branch, segments);
      if (segment.empty) {
        emptyBranches.push({ repositoryName: branch.repositoryId, branch: branch.branch, reason: segment.empty });
        return;
      }
      const found = segment as Exclude<BranchSegment, { empty: string }>;
      segments.push({
        projectId: owner,
        repositoryId: branch.repositoryId,
        repositoryName: branch.repositoryId,
        ...found,
      });
    } catch (error) {
      noteLimit(error);
      console.warn(
        '[CODE_AGENT][GITHUB][WORK_ITEM_CHANGES] rama omitida:',
        branch.branch,
        error && (error as ErrorLike)?.message,
      );
    }
  });

  // Un token rechazado no es "la HU no tiene código": se informa para que lo actualicen.
  if (authFailed && !segments.length) throw new CodeAgentError(401, 'Token de GitHub inválido, vencido o revocado.');
  const result = await finalizeWorkItemChanges(source, id, segments, omitted, emptyBranches);
  await markDefaultBranch(token, owner, result.groups);
  if (limits.length) {
    const resetAt = Math.max(...limits) || null;
    // Sin nada encontrado no se puede afirmar que la HU no tenga código: se informa el límite.
    if (!result.groups.length) throw limitError(resetAt);
    return { ...result, limitedUntil: resetAt ? new Date(resetAt).toISOString() : 'pronto' };
  }
  return result;
}

/**
 * Marca si lo último de cada grupo ya llegó a la rama principal de su repo. Es informativo: si GitHub
 * no responde, el grupo queda sin la marca.
 */
async function markDefaultBranch(token: string, owner: string, groups: ChangeGroup[]): Promise<void> {
  await mapLimit(groups, 6, async (group) => {
    try {
      const path = repoPath(owner, group.repositoryId);
      const { default_branch: branch } = await githubRequest<{ default_branch?: string }>(token, path);
      if (!branch) return;
      // Con «squash» el commit que queda en la rama es el del merge, no el de la rama del PR.
      const merged = group.prs.filter((pr) => pr.mergeCommit).sort((a, b) => b.id - a.id)[0];
      const commit = (merged && merged.mergeCommit) || group.lastCommit;
      const diff = await githubRequest<{ ahead_by?: number }>(
        token,
        `${path}/compare/${enc(branch)}...${enc(commit)}?per_page=1`,
      );
      group.defaultBranch = { name: branch, included: Number(diff.ahead_by) === 0 };
    } catch (error) {
      console.warn(
        '[CODE_AGENT][GITHUB][WORK_ITEM_CHANGES] rama principal sin comprobar:',
        group.repositoryName,
        error && (error as ErrorLike)?.message,
      );
    }
  });
}

/** Error para la pantalla cuando GitHub limitó las consultas: hasta cuándo, en hora de Colombia. */
function limitError(resetAt: number | null): CodeAgentError {
  const error = new CodeAgentError(
    429,
    `GitHub alcanzó el límite de consultas de tu token: no se pudo buscar el código de la HU. Se libera ${releaseText(resetAt)}; vuelve a importar la HU entonces.`,
  );
  error.resetAt = resetAt;
  return error;
}

/** Commits de una rama de la HU que no llegaron por un PR ya analizado. */
async function branchSegment(
  token: string,
  owner: string,
  branch: HuBranch,
  segments: ChangeSegment[],
): Promise<BranchSegment> {
  const tip = branch.tip || (await branchTip(token, owner, branch.repositoryId, branch.branch));
  if (!tip) return { empty: 'la rama ya no existe' };
  const ownPrs = segments.filter(
    (item) => item.pr && item.repositoryId === branch.repositoryId && item.pr.sourceBranch === branch.branch,
  );
  if (ownPrs.some((item) => item.sourceTip === tip)) return { empty: 'sin commits después del último PR' };

  const candidates = (ownPrs.length ? [(ownPrs[0].pr as PrInfo).targetBranch] : BASE_BRANCH_CANDIDATES).filter(
    (name) => name && name !== branch.branch,
  );
  const diffs = (
    await Promise.all(
      candidates.map((candidate) =>
        compare(token, owner, branch.repositoryId, candidate, tip).then(
          (diff) => ({ candidate, diff }),
          () => null,
        ),
      ),
    )
  ).filter(truthy);
  return segmentFromClosestBase(branch, tip, diffs, (diff: Comparison) => fileChangesOf(diff.files));
}

/** Ramas de la HU (con el ID en el nombre) en los repos del aplicativo: equivalente a "ramas vinculadas". */
async function getWorkItemLinkedBranches(
  token: string,
  owner: string,
  repoFilter: unknown,
  workItemId: unknown,
): Promise<{ projectId: string; repositoryId: string; branch: string }[]> {
  const id = Number(workItemId);
  if (!Number.isInteger(id) || id <= 0) throw new CodeAgentError(400, 'ID de HU inválido.');
  const prefixes = parseFilter(repoFilter);
  if (!prefixes.length) return [];
  const repos = await listRepositories(token, owner, repoFilter);
  const links: { projectId: string; repositoryId: string; branch: string }[] = [];
  await mapLimit(repos.slice(0, MAX_HU_REPOS), 6, async (repo) => {
    const list = await listBranches(token, owner, repo.name).catch(() => []);
    list
      .filter((branch) => workItemIdsInBranch(branch.name).includes(id))
      .forEach((branch) => links.push({ projectId: owner, repositoryId: repo.name, branch: branch.name }));
  });
  return links;
}

export { getWorkItemChanges, getWorkItemLinkedBranches };
