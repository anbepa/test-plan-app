/** Reglas puras para saber qué ramas y archivos pertenecen a una HU, comunes a Azure y GitHub. */
import { isReadableFile, mapLimit, type RepoSource, truthy } from './_code-common';
import { chainsChangedLines, type DiffSegment, fileChains } from './_code-diff';

/** Archivo cambiado en un PR, commit o rama. */
export interface FileChange {
  path: string;
  changeType: string;
  originalPath?: string;
}

/** PR de la HU, como lo reportan Azure o GitHub. */
export interface PrInfo {
  id: number;
  title: string;
  status: string;
  sourceBranch: string;
  targetBranch: string;
  /** Commit que quedó en la rama destino (GitHub, merge o squash). */
  mergeCommit?: string;
}

export interface RepoRef {
  projectId: string;
  repositoryId: string;
}

export type SegmentKind = 'pr' | 'commits' | 'branch';

/** Un PR, commit o rama de la HU con sus archivos, entre `baseCommit` y `targetCommit`. */
export interface ChangeSegment extends RepoRef {
  kind: SegmentKind;
  pr: PrInfo | null;
  repositoryName?: string;
  targetBranch: string;
  sourceBranch?: string;
  baseBranch?: string;
  sourceTip?: string;
  date?: string | null;
  baseCommit?: string | null;
  targetCommit?: string | null;
  files: FileChange[];
  comment?: string;
}

type ReadySegment = ChangeSegment & { baseCommit: string; targetCommit: string };

export interface OmittedPr {
  repositoryName: string;
  prId: number;
  title: string;
  reason: string;
}

export interface EmptyBranch {
  repositoryName: string;
  branch: string;
  reason: string;
}

export interface GroupFile {
  path: string;
  changeType: string;
  baseCommit: string;
  targetCommit: string;
  segments: DiffSegment[];
  previousDefinition?: string;
  exclude?: DiffSegment[];
}

/** Cambios de la HU en un repositorio y una rama destino. */
export interface ChangeGroup {
  kind: SegmentKind;
  projectId: string;
  repositoryId: string;
  repositoryName: string;
  targetBranch: string;
  sourceBranches: string[];
  prs: PrInfo[];
  commits: { sha: string; comment?: string }[];
  lastDate: string | null;
  lastCommit: string;
  files: GroupFile[];
  alsoMergedInto: string[];
  extraOver?: string;
  defaultBranch?: { name: string; included: boolean };
}

export interface WorkItemChanges {
  workItemId: number;
  groups: ChangeGroup[];
  omitted: OmittedPr[];
  emptyBranches: EmptyBranch[];
  limitedUntil?: string;
}

/** Paso común (Azure y GitHub): agrupa los tramos de la HU y quita lo repetido entre ramas. */
async function finalizeWorkItemChanges(
  source: RepoSource,
  id: number,
  segments: ChangeSegment[],
  omitted: OmittedPr[],
  emptyBranches: EmptyBranch[],
): Promise<WorkItemChanges> {
  const built = buildGroups(segments.filter((item): item is ReadySegment => !!(item.baseCommit && item.targetCommit)));
  const { groups, covered } = selectGroups(await resolvePreviousDefinitions(source, built));
  return {
    workItemId: id,
    groups: await dropRedundantBranchFiles(source, await refineCoveredGroups(source, groups, covered)),
    omitted,
    emptyBranches,
  };
}

const INTEGRATION_BRANCH = /^(releases?\/.+|current|current-qa|trunk|main|master|develop|dev|qa|staging)$/i;
/** Ramas de paso a producción o nivelación: llevan trabajo ya hecho (a veces de varias HUs), no el desarrollo de la HU. */
const PROMOTION_BRANCH =
  /(^|[/_-])(paso[-_]?(a[-_]?)?(pdn|prod|produccion|producción)|pdn|nivelar|nivelacion|nivelación|actualizar[-_]?current|sync)([/_-]|$)/i;
/** Ramas de trabajo replicadas sobre otra rama destino (p. ej. "...-on-trunk"). */
const PORT_BRANCH = /-on-[a-z0-9._-]+$/i;
/** Rama base para medir los commits propios de una rama sin PR, en orden de preferencia. */
const BASE_BRANCH_CANDIDATES = ['release/current', 'current', 'develop', 'trunk', 'main', 'master'];
/** Preferencia de rama destino cuando el mismo cambio llegó a varias: menor = preferida. */
const TARGET_PRIORITY = [
  /^releases?\/current$/i,
  /^current$/i,
  /^releases?\//i,
  /^(develop|dev)$/i,
  /^(current-qa|qa|staging)$/i,
  /^(trunk|main|master)$/i,
];
/** Un PR vinculado a más HUs que esto es un lote de integración, salvo que su rama nombre la HU. */
const MAX_WORK_ITEMS_PER_PR = 3;
const BUILD_CONFIG_FILE = /(\.gradle(\.kts)?|(^|\/)pom\.xml|(^|\/)package\.json|\.csproj|(^|\/)gradle\.properties)$/i;

const DATE_YYYYMMDD = /^20\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/;
const DATE_DDMMYYYY = /^(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])20\d{2}$/;

/** IDs de work item en el nombre de una rama: 6–8 dígitos sueltos (HU7794123, HA7932235, HU_7837004), sin fechas. */
function workItemIdsInBranch(branch: unknown): number[] {
  const ids: number[] = [];
  for (const match of String(branch || '').matchAll(/(?:^|\D)(\d{6,8})(?!\d)/g)) {
    if (DATE_YYYYMMDD.test(match[1]) || DATE_DDMMYYYY.test(match[1])) continue;
    ids.push(Number(match[1]));
  }
  return ids;
}

/** Rama de paso a producción, nivelación o que agrupa varias HUs: no es el desarrollo de una HU. */
function isPromotionBranch(branch: string): boolean {
  return INTEGRATION_BRANCH.test(branch) || PROMOTION_BRANCH.test(branch) || workItemIdsInBranch(branch).length > 1;
}

/** Motivo para no analizar un PR vinculado a la HU, o null si es trabajo de la HU. */
function foreignPrReason(pr: PrInfo, linkedWorkItems: number, workItemId: number): string | null {
  if (pr.status === 'abandoned') return 'PR abandonado';
  if (INTEGRATION_BRANCH.test(pr.sourceBranch)) return 'promoción entre ramas de integración';
  if (isPromotionBranch(pr.sourceBranch)) return 'paso a producción o nivelación (no es el desarrollo de la HU)';
  const ids = workItemIdsInBranch(pr.sourceBranch);
  if (ids.includes(workItemId)) return null;
  // Un PR vinculado solo a esta HU es de esta HU aunque reutilice una rama con el nombre de otra.
  if (ids.length && linkedWorkItems > 1) return `rama de la HU ${ids[0]}`;
  if (linkedWorkItems > MAX_WORK_ITEMS_PER_PR) return `PR vinculado a ${linkedWorkItems} HUs (lote de integración)`;
  return null;
}

/** Relación de un work item de Azure Boards (solo lo que se lee). */
export interface WorkItemRelation {
  rel?: string;
  url?: string;
}

export interface DevelopmentLinks {
  prs: (RepoRef & { prId: string })[];
  commits: (RepoRef & { sha: string })[];
  branches: (RepoRef & { branch: string })[];
}

function parseDevelopmentLinks(relations: WorkItemRelation[] | null | undefined): DevelopmentLinks {
  const prs: DevelopmentLinks['prs'] = [];
  const commits: DevelopmentLinks['commits'] = [];
  const branches = new Map<string, DevelopmentLinks['branches'][number]>();
  for (const relation of relations || []) {
    if (relation.rel !== 'ArtifactLink') continue;
    const url = decodeURIComponent(String(relation.url || ''));
    if (url.startsWith('vstfs:///Git/PullRequestId/')) {
      const [projectId, repositoryId, prId] = url.slice('vstfs:///Git/PullRequestId/'.length).split('/');
      if (projectId && repositoryId && prId) prs.push({ projectId, repositoryId, prId });
    } else if (url.startsWith('vstfs:///Git/Commit/')) {
      const [projectId, repositoryId, sha] = url.slice('vstfs:///Git/Commit/'.length).split('/');
      if (projectId && repositoryId && /^[0-9a-f]{40}$/i.test(sha || ''))
        commits.push({ projectId, repositoryId, sha });
    } else if (url.startsWith('vstfs:///Git/Ref/')) {
      const [projectId, repositoryId, ...rest] = url.slice('vstfs:///Git/Ref/'.length).split('/');
      const refName = rest.join('/');
      if (projectId && repositoryId && refName.startsWith('GB')) {
        const branch = refName.slice(2);
        branches.set(`${repositoryId}|${branch}`, { projectId, repositoryId, branch });
      }
    }
  }
  return { prs, commits, branches: Array.from(branches.values()) };
}

/** Agrupa por repo + rama destino; por archivo, base del primer cambio y destino del último. */
function buildGroups(segments: ReadySegment[]): ChangeGroup[] {
  const groupsByKey = new Map<string, ReadySegment[]>();
  for (const segment of segments) {
    const key = `${segment.repositoryId}|${segment.targetBranch}`;
    if (!groupsByKey.has(key)) groupsByKey.set(key, []);
    groupsByKey.get(key)!.push(segment);
  }

  const groups: ChangeGroup[] = [];
  for (const groupSegments of groupsByKey.values()) {
    groupSegments.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    const first = groupSegments[0];
    const last = groupSegments[groupSegments.length - 1];
    const files = new Map<string, GroupFile>();
    for (const segment of groupSegments) {
      const label = segment.pr ? `PR ${segment.pr.id}` : segment.sourceBranch || segment.targetCommit.slice(0, 10);
      for (const file of segment.files) {
        if (!isReadableFile(file.path)) continue;
        const existing = files.get(file.path);
        files.set(file.path, {
          path: file.path,
          changeType: existing && existing.changeType === 'add' ? 'add' : file.changeType,
          baseCommit: existing ? existing.baseCommit : segment.baseCommit,
          targetCommit: segment.targetCommit,
          // Cada PR/commit de la HU por separado: entre uno y otro pueden haberse integrado cambios de otras HUs.
          segments: [
            ...(existing ? existing.segments : []),
            {
              label,
              baseCommit: segment.baseCommit,
              targetCommit: segment.targetCommit,
              changeType: file.changeType,
              originalPath: file.originalPath || file.path,
            },
          ],
        });
      }
    }
    if (files.size === 0) continue;

    groups.push({
      kind: first.kind,
      projectId: first.projectId,
      repositoryId: first.repositoryId,
      repositoryName: groupSegments.map((item) => item.repositoryName).find(Boolean) || first.repositoryId,
      targetBranch: first.targetBranch,
      sourceBranches: Array.from(
        new Set(groupSegments.map((item) => (item.pr ? item.pr.sourceBranch : item.sourceBranch)).filter(truthy)),
      ),
      prs: groupSegments.map((item) => item.pr).filter(truthy),
      commits: groupSegments
        .filter((item) => !item.pr)
        .map((item) => ({ sha: item.targetCommit, comment: item.comment })),
      lastDate: last.date || null,
      lastCommit: last.targetCommit,
      files: Array.from(files.values()),
      alsoMergedInto: [],
    });
  }
  return groups;
}

function groupPriority(group: ChangeGroup): number[] {
  const kind = group.kind === 'pr' ? 0 : group.kind === 'commits' ? 1 : 2;
  const target = TARGET_PRIORITY.findIndex((pattern) => pattern.test(group.targetBranch));
  const port =
    group.sourceBranches.length > 0 && group.sourceBranches.every((branch) => PORT_BRANCH.test(branch)) ? 1 : 0;
  return [kind, port, target < 0 ? TARGET_PRIORITY.length : target];
}

/** Objeto de BD que crea/reemplaza un script SQL (las migraciones tipo Liquibase redefinen el objeto en un archivo nuevo). */
const SQL_OBJECT_DEFINITION =
  /\bcreate\s+(?:or\s+replace\s+)?(?:materialized\s+)?(view|function|procedure|trigger)\s+(?:if\s+not\s+exists\s+)?((?:"?[\w$]+"?\.)?"?[\w$]+"?)/i;
const MAX_PREVIOUS_DEFINITION_READS = 8;

function sqlObjectOf(content: string): { kind: string; name: string; shortName: string } | null {
  const match = SQL_OBJECT_DEFINITION.exec(content || '');
  if (!match) return null;
  const name = match[2].replace(/"/g, '').toLowerCase();
  return { kind: match[1].toLowerCase(), name, shortName: name.split('.').pop() as string };
}

/**
 * Un script SQL agregado por la HU que redefine un objeto existente (CREATE OR REPLACE VIEW/FUNCTION…) no es
 * código nuevo: se compara con la definición anterior del objeto en el repo para mostrar solo lo que cambió la
 * HU y no la vista/función completa (que incluye la lógica de otras HUs).
 */
async function resolvePreviousDefinitions(source: RepoSource, groups: ChangeGroup[]): Promise<ChangeGroup[]> {
  const trees = new Map<string, Promise<string[]>>();
  const treeAt = (group: ChangeGroup, commit: string): Promise<string[]> => {
    const key = `${group.repositoryId}|${commit}`;
    if (!trees.has(key)) {
      trees.set(
        key,
        source.treeFiles(group.projectId, group.repositoryId, commit).catch((): string[] => []),
      );
    }
    return trees.get(key)!;
  };
  const read = (group: ChangeGroup, commit: string, path: string) =>
    source.content(group.projectId, group.repositoryId, commit, path, 'commit').catch(() => '');
  const baseName = (path: string) => (path.split('/').pop() as string).toLowerCase();

  for (const group of groups) {
    for (const file of group.files) {
      const segment = file.segments[0];
      if (!/\.sql$/i.test(file.path) || !segment.changeType.includes('add')) continue;
      const object = sqlObjectOf(await read(group, segment.targetCommit, file.path));
      if (!object) continue;
      const candidates = (await treeAt(group, segment.baseCommit))
        .filter((path) => /\.sql$/i.test(path) && path !== file.path && baseName(path).includes(object.shortName))
        .sort((a, b) => baseName(b).localeCompare(baseName(a)))
        .slice(0, MAX_PREVIOUS_DEFINITION_READS);
      for (const candidate of candidates) {
        const previous = sqlObjectOf(await read(group, segment.baseCommit, candidate));
        if (previous && previous.kind === object.kind && previous.name === object.name) {
          segment.originalPath = candidate;
          segment.changeType = 'edit';
          if (file.changeType.includes('add')) file.changeType = 'edit';
          file.previousDefinition = candidate;
          break;
        }
      }
    }
  }
  return groups;
}

/** Contenido comparable: sin espacios repetidos y, en SQL, sin comentarios (p. ej. el --changeset de Liquibase). */
function comparableContent(path: string, content: string): string {
  const text = /\.sql$/i.test(path) ? String(content || '').replace(/--[^\n]*/g, '') : String(content || '');
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Una rama de la HU sin PR suele guardar borradores de lo que luego entró por PR con otro nombre de archivo
 * (copias, scripts renombrados). Esos archivos se descartan si su contenido ya está en un PR del mismo repo;
 * si no queda ninguno, la rama se informa como "también en".
 */
async function dropRedundantBranchFiles(source: RepoSource, groups: ChangeGroup[]): Promise<ChangeGroup[]> {
  const read = (group: ChangeGroup, file: GroupFile): Promise<string> =>
    file.changeType.includes('delete')
      ? Promise.resolve('')
      : source
          .content(group.projectId, group.repositoryId, file.targetCommit, file.path, 'commit')
          .then((content) => comparableContent(file.path, content))
          .catch(() => '');
  const result: ChangeGroup[] = [];
  for (const group of groups) {
    const others = groups.filter(
      (item) => item !== group && item.kind !== 'branch' && item.repositoryId === group.repositoryId,
    );
    if (group.kind !== 'branch' || !others.length) {
      result.push(group);
      continue;
    }
    const known = new Set(
      (await Promise.all(others.flatMap((other) => other.files.map((file) => read(other, file))))).filter(Boolean),
    );
    const contents = await Promise.all(group.files.map((file) => read(group, file)));
    const files = group.files.filter((_file, index) => !contents[index] || !known.has(contents[index]));
    if (files.some((file) => !BUILD_CONFIG_FILE.test(file.path))) {
      result.push({ ...group, files });
    } else {
      others[0].alsoMergedInto.push(group.targetBranch);
    }
  }
  return result;
}

/**
 * Una versión por cambio: si los archivos de código de un grupo ya están en
 * otro preferido del mismo repo (posible mismo trabajo integrado en otra rama),
 * se devuelve en `covered` junto a ese grupo para compararlos por contenido
 * (refineCoveredGroups) antes de informarlo como "también en".
 */
function selectGroups(groups: ChangeGroup[]): {
  groups: ChangeGroup[];
  covered: { group: ChangeGroup; keeper: ChangeGroup }[];
} {
  const ordered = groups.slice().sort((a, b) => {
    const pa = groupPriority(a);
    const pb = groupPriority(b);
    for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return String(b.lastDate || '').localeCompare(String(a.lastDate || ''));
  });

  const result: ChangeGroup[] = [];
  const covered: { group: ChangeGroup; keeper: ChangeGroup }[] = [];
  for (const group of ordered) {
    const codeFiles = group.files.filter((file) => !BUILD_CONFIG_FILE.test(file.path));
    const keeper = result.find(
      (kept) =>
        kept.repositoryId === group.repositoryId &&
        codeFiles.every((file) => kept.files.some((keptFile) => keptFile.path === file.path)),
    );
    if (keeper) {
      covered.push({ group, keeper });
      continue;
    }
    result.push(group);
  }
  return { groups: result, covered };
}

/**
 * Un grupo cubierto (p. ej. el port a trunk) solo se descarta si no trae líneas nuevas frente a su grupo
 * preferido; si las trae, se conserva con esos archivos y `exclude` para que el diff muestre solo lo adicional.
 */
async function refineCoveredGroups(
  source: RepoSource,
  groups: ChangeGroup[],
  covered: { group: ChangeGroup; keeper: ChangeGroup }[],
): Promise<ChangeGroup[]> {
  // Sin poder leerlo no se sabe si trae algo nuevo: null conserva el archivo en vez de descartarlo.
  const changedLines = (group: ChangeGroup, file: GroupFile) =>
    fileChains(source, group.projectId, group.repositoryId, file.path, file.segments).then(
      chainsChangedLines,
      () => null,
    );
  const isSubset = (a: Set<string>, b: Set<string>) => [...a].every((item) => b.has(item));
  for (const { group, keeper } of covered) {
    const files = group.files.filter((file) => !BUILD_CONFIG_FILE.test(file.path));
    // En paralelo y con el orden de siempre: son dos lecturas por archivo y una HU grande trae decenas.
    const compared = await mapLimit(files, 6, async (file): Promise<GroupFile | null> => {
      // selectGroups ya comprobó que el grupo preferido tiene este archivo.
      const keptFile = keeper.files.find((item) => item.path === file.path)!;
      const [own, kept] = await Promise.all([changedLines(group, file), changedLines(keeper, keptFile)]);
      const isNew = !own || !kept || !isSubset(own.added, kept.added) || !isSubset(own.removed, kept.removed);
      return isNew ? { ...file, exclude: keptFile.segments } : null;
    });
    const extra = compared.filter(truthy);
    if (extra.length) {
      groups.push({ ...group, files: extra, extraOver: keeper.targetBranch });
    } else {
      keeper.alsoMergedInto.push(group.targetBranch);
    }
  }
  return groups;
}

/**
 * Commits propios de una rama frente a la base más cercana (la de menos commits por delante).
 * `diffs` = [{ candidate, diff: { aheadCount, commonCommit, … } }]; `filesOf` saca los archivos de cada proveedor.
 */
export interface BaseDiff {
  aheadCount?: number | string | null;
  commonCommit?: string | null;
}

/** Commits propios de una rama (sin repositorio: lo agrega quien llama), o el motivo para no analizarla. */
export type BranchSegment =
  { empty: string } | (Omit<ChangeSegment, 'projectId' | 'repositoryId'> & { baseBranch: string; empty?: undefined });

function segmentFromClosestBase<D extends BaseDiff>(
  branch: { branch: string },
  tip: string,
  diffs: { candidate: string; diff: D }[],
  filesOf: (diff: D) => FileChange[],
): BranchSegment {
  if (!diffs.length) return { empty: 'no se encontró rama base para comparar' };
  const ahead = ({ diff }: { diff: D }) => Number(diff.aheadCount || 0);
  const closest = diffs.reduce((best, item) => (ahead(item) < ahead(best) ? item : best));
  const { candidate, diff } = closest;
  if (!ahead(closest)) return { empty: `sin commits propios frente a ${candidate}` };
  const files = filesOf(diff);
  if (!files.length) return { empty: `sin cambios de archivos frente a ${candidate}` };
  return {
    pr: null,
    kind: 'branch',
    targetBranch: `rama ${branch.branch}`,
    sourceBranch: branch.branch,
    baseBranch: candidate,
    date: new Date().toISOString(),
    baseCommit: diff.commonCommit,
    targetCommit: tip,
    files,
    comment: `${diff.aheadCount} commit(s) sin PR frente a ${candidate}`,
  };
}

export {
  BASE_BRANCH_CANDIDATES,
  finalizeWorkItemChanges,
  foreignPrReason,
  isPromotionBranch,
  parseDevelopmentLinks,
  segmentFromClosestBase,
  workItemIdsInBranch,
};
