/** Fuentes de evidencia del agente de código: PRs/commits de la HU, diffs precargados y comparación de ramas. */
import type {
  AzureBranchDiff,
  AzureFileDiff,
  CodeAgentEvent,
  WorkItemChangeGroup,
} from '@shared/models/code-agent.model';
import {
  BUILD_FILE,
  TEST_FILE,
  codeLayer,
  isFrontScreenFile,
  mapLimit,
  normalizePrefix,
  pickPreloadedDiffs,
  rankFiles,
  type CodeLayer,
} from './code-agent-files.utils';
import type { CodeAgentTools } from './code-agent-tools';
import {
  CODE_AGENT_BUDGET,
  type CodeAgentGateway,
  type RepoRef,
  type ToolErrorLike,
  type Workspace,
} from './code-agent-types';

/** Bloque del prompt con los cambios de la HU y las pantallas que tocó. */
export interface ChangesetEvidence {
  block: string;
  frontScreenPaths: string[];
  frontScreenRepo: Map<string, string>;
}

export class CodeEvidenceLoader {
  constructor(
    private readonly gateway: CodeAgentGateway,
    private readonly tools: CodeAgentTools,
  ) {}

  /** PRs omitidos y ramas sin código de la HU (para decirlo en la respuesta). */
  notes: string[] = [];

  /** Máximo de archivos que se analizan de una rama elegida a mano (suele traer trabajo de otras HUs). */
  private static readonly MAX_BRANCH_FILES = 60;

  async loadWorkItemWorkspaces(
    workItemId: number | undefined,
    emit: (event: CodeAgentEvent) => void,
    keywords: string[] = [],
  ): Promise<Workspace[]> {
    this.notes = [];
    if (!workItemId || !Number.isInteger(workItemId) || workItemId <= 0) return [];
    emit({ type: 'progress', message: `Buscando PRs y commits vinculados a la HU ${workItemId}…` });
    try {
      const changes = await this.gateway.getWorkItemChanges(workItemId);
      this.notes = [
        ...(changes.limitedUntil ? ['GitHub limitó las consultas: la lista de cambios puede estar incompleta.'] : []),
        ...(changes.omitted ?? []).map((pr) => `PR ${pr.prId} de ${pr.repositoryName} «${pr.title}»: ${pr.reason}`),
        ...(changes.emptyBranches ?? []).map((b) => `Rama ${b.repositoryName}:${b.branch}: ${b.reason}`),
      ];
      const workspaces = changes.groups.map((group: WorkItemChangeGroup) => ({
        name: group.repositoryName,
        ref: { project: group.projectId, repositoryId: group.repositoryId, commit: group.lastCommit },
        files: this.limitBranchFiles(group, keywords, emit),
        group,
      }));
      if (workspaces.length === 0) {
        emit({
          type: 'progress',
          message: 'La HU no tiene PRs/commits vinculados con código; se usará la rama seleccionada.',
        });
      }
      if (changes.omitted?.length) {
        const list = changes.omitted.map((pr) => `PR ${pr.prId} (${pr.reason})`).join(', ');
        emit({
          type: 'progress',
          message: `Se omiten ${changes.omitted.length} PR(s) que no son trabajo de la HU: ${list}.`,
        });
      }
      if (changes.emptyBranches?.length) {
        const list = changes.emptyBranches
          .map((branch) => `${branch.repositoryName}:${branch.branch} (${branch.reason})`)
          .join(', ');
        emit({ type: 'progress', message: `Ramas de la HU sin código para analizar: ${list}.` });
      }
      for (const ws of workspaces) {
        const prs =
          ws.group.prs.map((pr) => `PR ${pr.id}`).join(', ') ||
          (ws.group.kind === 'branch' ? 'cambios de la rama' : `${ws.group.commits.length} commit(s)`);
        const also =
          (ws.group.extraOver ? ` (cambios adicionales a ${ws.group.extraOver})` : '') +
          (ws.group.alsoMergedInto.length ? ` (también en ${ws.group.alsoMergedInto.join(', ')})` : '');
        emit({
          type: 'progress',
          message: `${ws.name} → ${ws.group.targetBranch}${also}: ${prs}, ${ws.files.length} archivo(s).`,
        });
      }
      return workspaces;
    } catch (caught) {
      const error = caught as ToolErrorLike | null | undefined;
      const message = error?.error?.message || error?.message || 'error';
      // Token vencido o revocado (424) o sin conexión (404): no es "la HU no tiene PRs"; se detiene con el motivo real.
      if (error?.status === 424 || error?.status === 404 || /token|configurad/i.test(message)) {
        throw new Error(`${message} La HU puede tener código: no se pudo leer.`);
      }
      emit({ type: 'tool', message: `⚠️ No se pudieron leer los PRs de la HU: ${message}.` });
      return [];
    }
  }

  /**
   * Una rama elegida a mano puede traer cientos de archivos de otras HUs: se
   * conservan los más parecidos a la HU (descripción y criterios). Los grupos
   * de PRs/commits vinculados nunca se recortan.
   */
  private limitBranchFiles(
    group: WorkItemChangeGroup,
    keywords: string[],
    emit: (event: CodeAgentEvent) => void,
  ): WorkItemChangeGroup['files'] {
    const max = CodeEvidenceLoader.MAX_BRANCH_FILES;
    if (group.kind !== 'branch' || group.files.length <= max) return group.files;
    const keep = new Set(
      rankFiles(
        group.files.map((file) => file.path),
        keywords,
      ).slice(0, max),
    );
    emit({
      type: 'tool',
      message: `⚠️ ${group.repositoryName}:${group.targetBranch} tiene ${group.files.length} archivos cambiados: se analizan los ${max} más relacionados con la HU.`,
    });
    return group.files.filter((file) => keep.has(file.path));
  }

  /** Precarga los diffs del conjunto de cambios (código primero, luego pruebas, build al final). */
  async buildChangesetBlock(
    workspaces: Workspace[],
    keywords: string[],
    emit: (event: CodeAgentEvent) => void,
  ): Promise<ChangesetEvidence> {
    const multiRepo = workspaces.length > 1;
    const entries = workspaces.flatMap((ws) => ws.files.map((file) => ({ ws, file })));
    const priority = (path: string) => (BUILD_FILE.test(path) ? 2 : TEST_FILE.test(path) ? 1 : 0);
    const rankedPaths = rankFiles(
      entries.map((entry) => entry.file.path),
      keywords,
    );
    const changedSet = new Set(entries.map((entry) => entry.file.path));
    const isScreen = (path: string) => isFrontScreenFile(path, changedSet);
    const screenFirst = (path: string) => (isScreen(path) ? 0 : 1);
    entries.sort(
      (a, b) =>
        priority(a.file.path) - priority(b.file.path) ||
        screenFirst(a.file.path) - screenFirst(b.file.path) ||
        rankedPaths.indexOf(a.file.path) - rankedPaths.indexOf(b.file.path),
    );
    const layerOf = (entry: { ws: Workspace; file: { path: string } }) => codeLayer(entry.file.path, entry.ws.name);
    const frontScreens = entries.filter((entry) => layerOf(entry) === 'front' && isScreen(entry.file.path));
    const frontScreenPaths = frontScreens.map((entry) => entry.file.path);

    emit({
      type: 'tool',
      message: `🧬 Precargando diffs de ${entries.filter((entry) => priority(entry.file.path) < 2).length} archivo(s) de la HU…`,
    });
    const diffs = await mapLimit(entries, CODE_AGENT_BUDGET.diffConcurrency, async ({ ws, file }) => {
      if (priority(file.path) === 2) return null; // build/config: solo se listan
      return this.gateway
        .getFileDiff(ws.ref, { path: file.path, changeType: file.changeType }, file.baseCommit, file.targetCommit, file)
        .catch(
          (error: ToolErrorLike | null | undefined) =>
            ({ path: file.path, error: error?.message || 'error' }) as AzureFileDiff,
        );
    });

    // Presupuesto repartido por capa: el back no debe dejar fuera la pantalla ni la BD de la HU.
    const preloaded = pickPreloadedDiffs(
      entries.map((entry, index) => ({
        layer: layerOf(entry),
        size: priority(entry.file.path) < 2 && diffs[index]?.diff ? diffs[index]!.diff!.length : 0,
      })),
      CODE_AGENT_BUDGET.preloadDiffChars,
    );
    const listed: string[] = [];
    const inlined: string[] = [];
    const layerCounts = new Map<CodeLayer, number>();
    entries.forEach(({ ws, file }, index) => {
      const label = multiRepo ? `${ws.name}:${file.path}` : file.path;
      const diff = diffs[index];
      const layer = layerOf({ ws, file });
      layerCounts.set(layer, (layerCounts.get(layer) || 0) + 1);
      const kind =
        priority(file.path) === 2
          ? 'build/config'
          : priority(file.path) === 1
            ? 'prueba'
            : isScreen(file.path)
              ? 'pantalla'
              : 'código';
      if (diff?.diff) this.tools.rememberDiff(file.path, diff.diff);
      if (diff && diff.diff && preloaded.has(index)) {
        inlined.push(
          `=== ${file.path} [${file.changeType}, ${kind}, capa ${layer}${multiRepo ? `, repo ${ws.name}` : ''}; +${diff.added}/-${diff.removed}] ===\n${diff.diff}`,
        );
      } else {
        listed.push(
          `- [${file.changeType}, ${kind}, capa ${layer}] ${label}${diff?.error ? ` (diff no disponible: ${diff.error})` : priority(file.path) < 2 ? ' (usa diff_file)' : ''}`,
        );
      }
    });
    const layersLine = (['front', 'back', 'bd'] as CodeLayer[])
      .filter((layer) => layerCounts.get(layer))
      .map((layer) => `${layer} (${layerCounts.get(layer)} archivo(s))`)
      .join(', ');

    const header = workspaces
      .map((ws) => {
        const group = ws.group;
        const prs = group.prs.map(
          (pr) => `PR ${pr.id} "${pr.title}" (${pr.status}, ${pr.sourceBranch} → ${pr.targetBranch})`,
        );
        const commits = group.commits.map((commit) => `commit ${commit.sha.slice(0, 8)} "${commit.comment || ''}"`);
        const extra = group.extraOver
          ? ` (trae cambios adicionales a los de ${group.extraOver}; sus diffs muestran solo lo adicional)`
          : '';
        return `Repositorio ${ws.name} → ${group.targetBranch}${extra}${group.alsoMergedInto.length ? ` (también integrado en ${group.alsoMergedInto.join(', ')})` : ''}:\n${[...prs, ...commits].map((line) => `  - ${line}`).join('\n')}`;
      })
      .join('\n');

    const block = [
      'CAMBIOS DE CÓDIGO DE LA HU (PRs/commits vinculados en Azure Boards; es exactamente lo que se construyó para esta HU):',
      header,
      layersLine ? `\nCAPAS QUE CAMBIÓ LA HU: ${layersLine}.` : '',
      frontScreenPaths.length
        ? `ARCHIVOS DE PANTALLA DE LA HU (revísalos antes de finish; la pantalla nueva solo existe en estos cambios, no en la rama principal que consulta search_app):\n${frontScreenPaths.map((path) => `- ${path}`).join('\n')}`
        : '',
      '',
      inlined.length
        ? `DIFFS (líneas "+" agregadas, "-" eliminadas, espacios normalizados):\n\n${inlined.join('\n\n')}`
        : '',
      listed.length ? `\nOTROS ARCHIVOS CAMBIADOS (no precargados):\n${listed.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const frontScreenRepo = new Map(frontScreens.map((entry) => [entry.file.path, entry.ws.name]));
    return { block, frontScreenPaths, frontScreenRepo };
  }

  async loadBranchDiff(
    ref: RepoRef,
    baseBranch: string,
    scopePath: string,
    emit: (event: CodeAgentEvent) => void,
  ): Promise<AzureBranchDiff | null> {
    if (!baseBranch || baseBranch === ref.branch) return null;

    emit({ type: 'progress', message: `Comparando ${ref.branch} contra ${baseBranch}…` });
    try {
      const diff = await this.gateway.getBranchDiff(ref, baseBranch);
      const prefix = normalizePrefix(scopePath);
      if (prefix) {
        diff.changes = diff.changes.filter((change) => change.path.toLowerCase().startsWith(prefix));
      }
      emit({
        type: 'progress',
        message: diff.changes.length
          ? `La rama tiene ${diff.aheadCount} commit(s) propios y ${diff.changes.length} archivo(s) de código modificados vs ${baseBranch}.`
          : `La rama no tiene cambios de código propios vs ${baseBranch}; se explorará el código existente.`,
      });
      return diff;
    } catch (caught) {
      const error = caught as ToolErrorLike | null | undefined;
      emit({
        type: 'tool',
        message: `⚠️ No se pudo comparar con ${baseBranch}: ${error?.error?.message || error?.message || 'error'}. Se explora la rama completa.`,
      });
      return null;
    }
  }
}
