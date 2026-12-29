import type {
  AzureAppSearchResult,
  AzureBranchDiff,
  AzureRepoSearchResult,
  CodeAgentEvent,
} from '@domain/models/code-agent.model';
import { limitedNotice, linesPerRepo } from './code-agent-context.utils';
import {
  normalizePath,
  normalizePrefix,
  normalizeText,
  rankFiles,
  readsByRepo,
  resolveWorkspace,
  splitRepoPaths,
  treesFor,
} from './code-agent-files.utils';
import {
  CODE_AGENT_BUDGET,
  type AppScope,
  type CodeAgentGateway,
  type RepoRef,
  type RepoTree,
  type ToolArgs,
  type ToolErrorLike,
  type ToolFileArg,
  type Workspace,
} from './code-agent-types';

/** Opciones de búsqueda del agente (ver `CodeAgentRunner.searchOptions`). */
export interface CodeSearchOptions {
  thorough: boolean;
  maxFiles: number;
  fallbackToApp: boolean;
  maxAppSearches?: number;
}

/** Lo que una herramienta necesita de la sesión abierta. */
export interface ToolContext {
  primaryRef: RepoRef;
  workspaces: Workspace[];
  branchDiff: AzureBranchDiff | null;
  treeFiles: string[];
  rankedFiles: string[];
  repoTrees: RepoTree[];
  filesReviewed: Set<string>;
  emit: (event: CodeAgentEvent) => void;
  appScope: AppScope | null;
}

/** Herramientas de código (diff_file, read_files, search_code, search_app, list_files) y su memoria por corrida. */
export class CodeAgentTools {
  /** Diffs vistos en la corrida (precargados o pedidos con diff_file), por ruta. */
  readonly seenDiffs = new Map<string, string>();
  /** Búsquedas en el aplicativo ya hechas en esta corrida, por término (agente y receta las comparten). */
  private appSearchCache = new Map<string, AzureAppSearchResult['matches']>();
  private appSearches = 0;
  /** Repos del aplicativo vistos en search_app (nombre real y rama principal), para leerlos aunque no sean de la HU. */
  private appRepos = new Map<string, { name: string; branch: string }>();
  private appTrees = new Map<string, Promise<string[]>>();

  constructor(
    private gateway: CodeAgentGateway,
    private options: () => CodeSearchOptions,
  ) {}

  /** Corrida nueva: olvida diffs y búsquedas anteriores. */
  reset(): void {
    this.seenDiffs.clear();
    this.appSearchCache.clear();
  }

  /** Sesión nueva: vuelve a contar las búsquedas en el aplicativo. */
  resetAppSearches(): void {
    this.appSearches = 0;
  }

  /** Una ruta puede cambiar en varias ramas destino de la HU (p. ej. release/current y trunk): se conservan todos. */
  rememberDiff(path: string, diff: string): void {
    const previous = this.seenDiffs.get(path);
    if (previous?.includes(diff)) return;
    this.seenDiffs.set(path, previous ? `${previous}\n${diff}` : diff);
  }

  async executeTool(name: string, args: ToolArgs, ctx: ToolContext): Promise<string> {
    if (name !== 'read_files') return this.runTool(name, args, ctx);
    const reads = readsByRepo(args);
    return (await Promise.all(reads.map((read) => this.runTool(name, read, ctx)))).join('\n\n');
  }

  private async runTool(name: string, args: ToolArgs, ctx: ToolContext): Promise<string> {
    // Otro repo del aplicativo (no es de la HU): se lee su rama principal.
    const external = name === 'read_files' || name === 'list_files' ? this.externalAppRepo(args, ctx) : null;
    if (external) return this.runExternalTool(name, args, external, ctx);
    // Rutas con el repo delante ("REPO:/ruta", como las muestran list_files/search_code con varios repos).
    const repoFromPath = splitRepoPaths(args, ctx.workspaces);
    const repo = args.repo || repoFromPath;

    try {
      switch (name) {
        case 'diff_file':
          return await this.diffFile(args, ctx, repo);
        case 'list_files':
          return await this.listFiles(args, ctx, repo);
        case 'search_code':
          return await this.searchCode(args, ctx, repo);
        case 'read_files':
          return await this.readFiles(args, ctx, repo);
        case 'search_app':
          return await this.searchApp(args, ctx);
        case 'finish':
          return 'El argumento "technical_context" llegó vacío. Vuelve a llamar a finish con el contexto técnico completo.';
        default:
          return `Herramienta desconocida: ${name}`;
      }
    } catch (caught) {
      const error = caught as ToolErrorLike | null | undefined;
      const message = error?.error?.message || error?.message || 'Error desconocido';
      ctx.emit({ type: 'tool', message: `⚠️ ${name}: ${message}` });
      return `ERROR al ejecutar ${name}: ${message}`;
    }
  }

  private async diffFile(args: ToolArgs, ctx: ToolContext, repo: unknown): Promise<string> {
    const { emit, filesReviewed } = ctx;
    const workspace = resolveWorkspace(ctx.workspaces, repo);
    const ref = workspace ? workspace.ref : ctx.primaryRef;
    const requested = normalizePath(args.path);
    const wsFile = workspace?.files.find((file) => file.path.toLowerCase() === requested);
    if (wsFile) {
      emit({ type: 'tool', message: `🧬 Diff de ${wsFile.path.split('/').pop()}` });
      const fileDiff = await this.gateway.getFileDiff(
        ref,
        { path: wsFile.path, changeType: wsFile.changeType },
        wsFile.baseCommit,
        wsFile.targetCommit,
        wsFile,
      );
      if (fileDiff.error) return `=== ${wsFile.path} ===\nERROR: ${fileDiff.error}`;
      filesReviewed.add(wsFile.path);
      if (fileDiff.diff) this.rememberDiff(wsFile.path, fileDiff.diff);
      return `=== ${wsFile.path} (+${fileDiff.added}/-${fileDiff.removed}) ===\n${fileDiff.diff}`;
    }
    const change = ctx.branchDiff?.changes.find((item) => item.path.toLowerCase() === requested);
    if (!change || !ctx.branchDiff?.commonCommit || !ctx.branchDiff.targetCommit) {
      return 'Ese archivo no está en los cambios de la HU. Usa read_files para leerlo completo.';
    }
    emit({ type: 'tool', message: `🧬 Diff de ${change.path.split('/').pop()} (${change.changeType})` });
    const fileDiff = await this.gateway.getFileDiff(
      ref,
      change,
      ctx.branchDiff.commonCommit,
      ctx.branchDiff.targetCommit,
    );
    if (fileDiff.error) return `=== ${change.path} ===\nERROR: ${fileDiff.error}`;
    filesReviewed.add(change.path);
    if (fileDiff.diff) this.rememberDiff(change.path, fileDiff.diff);
    return `=== ${change.path} (${change.changeType}; +${fileDiff.added}/-${fileDiff.removed}) ===\n${fileDiff.diff}`;
  }

  private async listFiles(args: ToolArgs, ctx: ToolContext, repo: unknown): Promise<string> {
    const { emit } = ctx;
    const prefix = normalizePrefix(args.path_prefix);
    const contains = String(args.contains || '').toLowerCase();
    const trees = treesFor(ctx.repoTrees, repo);
    const multi = ctx.repoTrees.length > 1;
    const matches = trees.flatMap((repoTree) =>
      repoTree.files
        .filter(
          (path) =>
            (!prefix || path.toLowerCase().startsWith(prefix)) && (!contains || path.toLowerCase().includes(contains)),
        )
        .map((path) => (multi ? `${repoTree.name}:${path}` : path)),
    );
    emit({
      type: 'tool',
      message: `📂 Listando ${prefix || '/'}${contains ? ` (“${contains}”)` : ''}${trees.length > 1 ? ` en ${trees.length} repos` : multi ? ` en ${trees[0]?.name}` : ''}: ${matches.length} archivos`,
    });
    const shown = matches.slice(0, 150);
    return shown.length
      ? `${shown.join('\n')}${matches.length > shown.length ? `\n…y ${matches.length - shown.length} más (acota con path_prefix/contains)` : ''}`
      : 'Sin coincidencias.';
  }

  private async searchCode(args: ToolArgs, ctx: ToolContext, repo: unknown): Promise<string> {
    const { emit } = ctx;
    const terms: string[] = (Array.isArray(args.terms) ? args.terms : [args.terms])
      .map(String)
      .filter(Boolean)
      .slice(0, 8);
    const prefix = normalizePrefix(args.path_prefix);
    const trees = treesFor(ctx.repoTrees, repo);
    const multi = ctx.repoTrees.length > 1;
    const normalizedTerms = terms.map((term) => normalizeText(term));
    // El cupo de archivos se reparte entre los repos de la HU, por afinidad de nombre con los términos.
    const pools = trees.map((repoTree) => ({
      repoTree,
      pool: prefix ? repoTree.files.filter((path) => path.toLowerCase().startsWith(prefix)) : repoTree.files,
    }));
    const poolSize = pools.reduce((sum, item) => sum + item.pool.length, 0);
    const limits = this.gateway.searchLimits?.() || {
      batchSize: CODE_AGENT_BUDGET.searchBatchSize,
      maxFiles: CODE_AGENT_BUDGET.maxSearchFiles,
    };
    const perRepo = Math.max(
      limits.batchSize === CODE_AGENT_BUDGET.searchBatchSize ? CODE_AGENT_BUDGET.searchBatchSize : 1,
      Math.floor(limits.maxFiles / Math.max(1, pools.length)),
    );
    const plan = pools.map(({ repoTree, pool }) => ({
      repoTree,
      files: rankFiles(pool, normalizedTerms).slice(0, perRepo),
    }));
    const candidateCount = plan.reduce((sum, item) => sum + item.files.length, 0);
    emit({
      type: 'tool',
      message: `🔎 Buscando “${terms.join(', ')}” en ${candidateCount} archivos${plan.length > 1 ? ` de ${plan.length} repos` : ''}`,
    });
    if (candidateCount === 0) return 'No hay archivos candidatos para buscar.';
    // El backend lee hasta 30 archivos por llamada: se reparte en lotes paralelos.
    const runBatches = async (tiers: { repoTree: RepoTree; files: string[] }[]) => {
      const batches: { ref: RepoRef; name: string; files: string[] }[] = [];
      for (const { repoTree, files } of tiers) {
        for (let i = 0; i < files.length; i += limits.batchSize) {
          batches.push({ ref: repoTree.ref, name: repoTree.name, files: files.slice(i, i + limits.batchSize) });
        }
      }
      const results = await Promise.all(
        batches.map((batch) =>
          this.gateway
            .search(batch.ref, terms, batch.files)
            .then((result) => ({
              ...result,
              matches: result.matches.map((match) => ({
                ...match,
                path: multi ? `${batch.name}:${match.path}` : match.path,
              })),
            }))
            .catch(() => ({ searchedFiles: 0, matches: [] as AzureRepoSearchResult['matches'] })),
        ),
      );
      return {
        searched: results.reduce((sum, result) => sum + result.searchedFiles, 0),
        matches: results.flatMap((result) => result.matches),
      };
    };
    let { searched, matches } = await runBatches(plan);

    // Búsqueda ampliada: los siguientes archivos por afinidad, en tandas, hasta encontrar algo o llegar al tope.
    if (!matches.length && this.options().thorough) {
      const ranked = pools.map(({ repoTree, pool }) => ({
        repoTree,
        files: rankFiles(pool, normalizedTerms),
      }));
      const step = Math.max(perRepo, 1);
      let offset = perRepo;
      while (!matches.length && searched < Math.min(poolSize, this.options().maxFiles)) {
        const tier = ranked
          .map(({ repoTree, files }) => ({ repoTree, files: files.slice(offset, offset + step) }))
          .filter((item) => item.files.length);
        if (!tier.length) break;
        const count = tier.reduce((sum, item) => sum + item.files.length, 0);
        emit({ type: 'tool', message: `🔎 Ampliando la búsqueda a ${count} archivos más (ya van ${searched})` });
        const next = await runBatches(tier);
        searched += next.searched;
        matches = next.matches;
        offset += step;
      }
    }
    matches = matches.slice(0, CODE_AGENT_BUDGET.maxSearchMatches);
    const coverage =
      searched < poolSize
        ? `Búsqueda PARCIAL: ${searched} de ${poolSize} archivos (los más afines por nombre); que no aparezca no prueba que no exista.`
        : `Búsqueda completa: ${searched} archivos.`;

    // Sin nada en la rama de la HU: índice de texto completo del aplicativo (rama principal de cada repo).
    let appBlock = '';
    if (!matches.length && this.options().fallbackToApp && ctx.appScope && this.gateway.searchApp) {
      const appTerms = terms.filter((term) => term.trim().length >= 3).slice(0, 4);
      if (appTerms.length) {
        emit({
          type: 'tool',
          message: `🌐 Sin resultados en la rama: buscando “${appTerms.join(', ')}” en todo el aplicativo`,
        });
        try {
          const app = await this.searchAppCached(ctx.appScope.projectId, ctx.appScope.repoPrefixes, appTerms);
          appBlock = app.matches.length
            ? `\nEn el índice del aplicativo (rama principal de cada repo; puede diferir de la rama de la HU), ${app.matches.length} coincidencia(s):\n` +
              app.matches
                .map((match) => `${match.repositoryName}:${match.path}:${match.line}: ${match.text}`)
                .join('\n')
            : '\nTampoco hay coincidencias en el índice del aplicativo.';
        } catch {
          appBlock = '';
        }
      }
    }
    return matches.length
      ? `${coverage}\n${matches.map((match) => `${match.path}:${match.line}: ${match.text}`).join('\n')}`
      : `Sin coincidencias. ${coverage}${appBlock}`;
  }

  private async readFiles(args: ToolArgs, ctx: ToolContext, repo: unknown): Promise<string> {
    const { emit, filesReviewed } = ctx;
    const ref = resolveWorkspace(ctx.workspaces, repo)?.ref ?? ctx.primaryRef;
    const requested = (Array.isArray(args.files) ? args.files : [])
      .slice(0, 6)
      .map((file: ToolFileArg | null | undefined) => ({
        path: String(file?.path || ''),
        startLine: Number(file?.start_line) || undefined,
        endLine: Number(file?.end_line) || undefined,
      }))
      .filter((file: { path: string }) => file.path);
    if (requested.length === 0) return 'Debes indicar al menos un archivo en "files".';

    emit({
      type: 'tool',
      message: `📄 Leyendo ${requested.map((file: { path: string }) => file.path.split('/').pop()).join(', ')}`,
    });
    const files = await this.gateway.readFiles(ref, requested);
    return files
      .map((file) => {
        if (file.error) return `=== ${file.path} ===\nERROR: ${file.error}`;
        filesReviewed.add(file.path);
        const header = `=== ${file.path} (líneas ${file.startLine}-${file.endLine} de ${file.totalLines}${file.truncated ? ', truncado' : ''}) ===`;
        return `${header}\n${file.content}`;
      })
      .join('\n\n');
  }

  private async searchApp(args: ToolArgs, ctx: ToolContext): Promise<string> {
    const { emit } = ctx;
    const terms: string[] = (Array.isArray(args.terms) ? args.terms : [args.terms])
      .map(String)
      .filter((term: string) => term.trim().length >= 3)
      .slice(0, 4);
    if (!ctx.appScope || !this.gateway.searchApp)
      return 'La búsqueda en el aplicativo no está disponible; usa search_code.';
    if (!terms.length) return 'Indica al menos un término de 3 o más caracteres.';
    if (++this.appSearches > (this.options().maxAppSearches ?? CODE_AGENT_BUDGET.maxAppSearches)) {
      return 'Límite de búsquedas en el aplicativo alcanzado. Lo que no encontraste márcalo "no verificable en el repositorio" y llama a finish.';
    }
    emit({
      type: 'tool',
      message: `🌐 Buscando “${terms.join(', ')}” en los repos ${ctx.appScope.repoPrefixes.join(', ')}*`,
    });
    const result = await this.searchAppCached(ctx.appScope.projectId, ctx.appScope.repoPrefixes, terms);
    if (result.limitedTerms.length)
      emit({ type: 'tool', message: `⏳ GitHub limitó la búsqueda de: ${result.limitedTerms.join(', ')}` });
    return (
      (result.matches.length
        ? `${result.totalCount}${result.capped ? ' o más' : ''} coincidencia(s) en el aplicativo (rama principal de cada repo); se muestran ${result.matches.length}:${linesPerRepo(result)}\n` +
          result.matches.map((match) => `${match.repositoryName}:${match.path}:${match.line}: ${match.text}`).join('\n')
        : result.limitedTerms.length < terms.length
          ? 'Sin coincidencias en los repos del aplicativo.'
          : '') + limitedNotice(result.limitedTerms)
    );
  }

  /**
   * search_app con memoria por término dentro de la corrida: un término ya buscado (por el agente o la receta)
   * no se vuelve a pedir a GitHub. Los términos que GitHub no dejó buscar no se guardan, para reintentarlos.
   */
  async searchAppCached(
    projectId: string,
    repoPrefixes: string[],
    terms: string[],
  ): Promise<AzureAppSearchResult & { limitedTerms: string[] }> {
    const key = (term: string) => `${projectId}|${repoPrefixes.join(',')}|${term.trim().toLowerCase()}`;
    const pending = terms.filter((term) => !this.appSearchCache.has(key(term)));
    let totalCount = 0;
    let limitedTerms: string[] = [];
    let counts: Pick<AzureAppSearchResult, 'byRepo' | 'capped'> = {};
    if (pending.length && this.gateway.searchApp) {
      const found = await this.gateway.searchApp(projectId, repoPrefixes, pending);
      totalCount = found.totalCount;
      counts = { byRepo: found.byRepo, capped: found.capped };
      limitedTerms = found.limitedTerms || [];
      const limited = new Set(limitedTerms.map((term) => term.toLowerCase()));
      for (const term of pending) {
        if (limited.has(term.toLowerCase())) continue;
        const lower = term.trim().toLowerCase();
        this.appSearchCache.set(
          key(term),
          found.matches.filter((match) => match.text.toLowerCase().includes(lower)),
        );
      }
    }
    const seen = new Set<string>();
    const matches: AzureAppSearchResult['matches'] = [];
    for (const term of terms) {
      for (const match of this.appSearchCache.get(key(term)) || []) {
        const id = `${match.repositoryName}|${match.path}|${match.line}`;
        this.rememberAppRepo(match.repositoryName, match.branch);
        if (!seen.has(id)) {
          seen.add(id);
          matches.push(match);
        }
      }
    }
    return {
      ...counts,
      totalCount: Math.max(totalCount, matches.length),
      matches: matches.slice(0, CODE_AGENT_BUDGET.maxSearchMatches),
      limitedTerms,
    };
  }

  /** Árbol de cada repo de la HU (el principal ya descargado; los demás en paralelo). */
  async loadRepoTrees(
    workspaces: Workspace[],
    primaryFiles: string[],
    keywords: string[],
    primaryRef: RepoRef,
  ): Promise<RepoTree[]> {
    const byName = new Map<string, Workspace>();
    workspaces.forEach((ws) => {
      if (!byName.has(ws.name)) byName.set(ws.name, ws);
    });
    const list = Array.from(byName.values());
    if (list.length <= 1) {
      // Sin cambios de la HU (repo y rama elegidos a mano) se busca en el repo principal.
      return [{ name: list[0]?.name || '', ref: list[0]?.ref || primaryRef, files: primaryFiles }];
    }
    return Promise.all(
      list.map(async (ws, index) => ({
        name: ws.name,
        ref: ws.ref,
        files: rankFiles(
          index === 0
            ? primaryFiles
            : (await this.gateway.getTree(ws.ref, '/').catch(() => ({ files: [] as string[] }))).files,
          keywords,
        ),
      })),
    );
  }

  private rememberAppRepo(name: string, branch?: string): void {
    if (!name) return;
    const key = name.toLowerCase();
    const known = this.appRepos.get(key);
    const real = branch && branch !== 'HEAD' ? branch : '';
    if (!known || (real && known.branch === 'HEAD')) this.appRepos.set(key, { name, branch: real || 'HEAD' });
  }

  /**
   * Si read_files/list_files apuntan a un repo del aplicativo que no es de la HU (por "repo" o por el prefijo
   * "REPO:/ruta" que muestra search_app), devuelve ese repo y deja las rutas sin el prefijo.
   */
  private externalAppRepo(
    args: ToolArgs,
    ctx: { workspaces: Workspace[]; appScope: AppScope | null },
  ): { name: string; ref: RepoRef } | null {
    const scope = ctx.appScope;
    if (!scope || !args) return null;
    const isWorkspace = (repo: string) => ctx.workspaces.some((ws) => ws.name.toLowerCase() === repo.toLowerCase());
    const prefixOf = (value: unknown) =>
      typeof value === 'string' ? value.match(/^([A-Za-z0-9_.-]{3,}):(\/?[^:]*?)(?::\d+(?:-\d+)?)?$/) : null;
    let candidate = String(args.repo || '').trim();
    if (!candidate) {
      const first =
        prefixOf(args.path) ||
        prefixOf(args.path_prefix) ||
        (Array.isArray(args.files) ? prefixOf(args.files[0]?.path) : null);
      candidate = first ? first[1] : '';
    }
    if (!candidate || isWorkspace(candidate)) return null;
    const known = this.appRepos.get(candidate.toLowerCase());
    const inScope = scope.repoPrefixes.some((prefix) =>
      candidate.toLowerCase().startsWith(String(prefix).toLowerCase()),
    );
    if (!known && !inScope) return null;
    const name = known?.name || candidate;
    const strip = (value: unknown) => {
      const match = prefixOf(value);
      const path = match && match[1].toLowerCase() === name.toLowerCase() ? match[2] : value;
      return typeof path === 'string' && path && !path.startsWith('/') ? `/${path}` : path;
    };
    args.repo = name;
    args.path = strip(args.path);
    args.path_prefix = strip(args.path_prefix);
    if (Array.isArray(args.files))
      args.files = args.files.map((file: unknown) =>
        file && typeof file === 'object' ? { ...file, path: strip((file as ToolFileArg).path) } : file,
      );
    return { name, ref: { project: scope.projectId, repositoryId: name, branch: known?.branch || 'HEAD' } };
  }

  /** read_files y list_files sobre un repo del aplicativo fuera de la HU (rama principal). */
  private async runExternalTool(
    name: string,
    args: ToolArgs,
    repo: { name: string; ref: RepoRef },
    ctx: { filesReviewed: Set<string>; emit: (event: CodeAgentEvent) => void },
  ): Promise<string> {
    const { emit, filesReviewed } = ctx;
    try {
      if (name === 'list_files') {
        const prefix = normalizePrefix(args.path_prefix);
        const contains = String(args.contains || '').toLowerCase();
        const key = repo.name.toLowerCase();
        if (!this.appTrees.has(key)) {
          this.appTrees.set(
            key,
            this.gateway
              .getTree(repo.ref, '/')
              .then((tree) => tree.files)
              .catch((error) => {
                this.appTrees.delete(key);
                throw error;
              }),
          );
        }
        const files = await this.appTrees.get(key)!;
        const matches = files.filter(
          (path) =>
            (!prefix || path.toLowerCase().startsWith(prefix)) && (!contains || path.toLowerCase().includes(contains)),
        );
        emit({
          type: 'tool',
          message: `📂 Listando ${repo.name}:${prefix || '/'}${contains ? ` (“${contains}”)` : ''}: ${matches.length} archivos`,
        });
        const shown = matches.slice(0, 150).map((path) => `${repo.name}:${path}`);
        return shown.length
          ? `${shown.join('\n')}${matches.length > shown.length ? `\n…y ${matches.length - shown.length} más (acota con path_prefix/contains)` : ''}`
          : 'Sin coincidencias.';
      }
      const requested = (Array.isArray(args.files) ? args.files : [])
        .slice(0, 6)
        .map((file: ToolFileArg | null | undefined) => ({
          path: String(file?.path || ''),
          startLine: Number(file?.start_line) || undefined,
          endLine: Number(file?.end_line) || undefined,
        }))
        .filter((file: { path: string }) => file.path);
      if (requested.length === 0) return 'Debes indicar al menos un archivo en "files".';
      emit({
        type: 'tool',
        message: `📄 Leyendo ${repo.name}: ${requested.map((file: { path: string }) => file.path.split('/').pop()).join(', ')}`,
      });
      const files = await this.gateway.readFiles(repo.ref, requested);
      const branch = repo.ref.branch === 'HEAD' ? 'rama principal' : `rama ${repo.ref.branch}`;
      return files
        .map((file) => {
          if (file.error) return `=== ${repo.name}:${file.path} ===\nERROR: ${file.error}`;
          filesReviewed.add(`${repo.name}:${file.path}`);
          return `=== ${repo.name}:${file.path} (${branch}, líneas ${file.startLine}-${file.endLine} de ${file.totalLines}${file.truncated ? ', truncado' : ''}) ===\n${file.content}`;
        })
        .join('\n\n');
    } catch (caught) {
      const error = caught as ToolErrorLike | null | undefined;
      const message = error?.error?.message || error?.message || 'Error desconocido';
      emit({ type: 'tool', message: `⚠️ ${name} en ${repo.name}: ${message}` });
      return `ERROR al ejecutar ${name} en ${repo.name}: ${message}`;
    }
  }
}
