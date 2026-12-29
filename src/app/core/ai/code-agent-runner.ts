import { isQuotaError } from './ai-quota';
import { CODE_AGENT_PROMPTS, type CodeEvidenceSource } from '../config/code-agent-prompts.config';
import type { AzureBranchDiff, CodeAgentEvent, CodeExplorationInput } from '@domain/models/code-agent.model';
import {
  buildCriteriaContext,
  citedChangedPaths,
  judgeFacts,
  mergeJudgeVotes,
  reconcileChangeLabels,
  replaceSection,
  validateEquivalences,
} from './code-agent-context.utils';
import {
  buildBranchChangesSummary,
  buildTreeSummary,
  extractKeywords,
  quotedTexts,
  rankFiles,
  resolveAppScope,
  TEST_FILE,
} from './code-agent-files.utils';
import { CodeEvidenceLoader } from './code-agent-evidence';
import { buildDataRecipe } from './code-agent-recipe';
import { CodeAgentTools, type CodeSearchOptions, type ToolContext } from './code-agent-tools';
import {
  CODE_AGENT_BUDGET,
  type AppScope,
  type ChatMessage,
  type CodeAgentGateway,
  type CodeAgentResult,
  type CodeSession,
  type RepoRef,
  type RepoTree,
  type ToolArgs,
} from './code-agent-types';

export * from './code-agent-context.utils';
export * from './code-agent-files.utils';
export * from './code-agent-types';

/**
 * Agente de exploración de código, sin dependencias de Angular.
 * Lo usa CodeExplorerAgentService en la app y el arnés de pruebas en Node,
 * así ambos ejecutan exactamente la misma lógica. La exploración corre en un
 * grafo de LangGraph.js (code-context-graph), como los dos chats.
 */
export class CodeAgentRunner {
  private changedPaths: string[] = [];
  /** Archivos de pantalla (front) que cambió la HU: el agente debe revisarlos antes de terminar. */
  private frontScreenPaths: string[] = [];
  private frontReminderSent = false;
  private frontScreenRepo = new Map<string, string>();
  private appScope: AppScope | null = null;

  /**
   * Búsqueda ampliada (agente de la HU): si los archivos más afines no tienen coincidencias, sigue con los
   * siguientes en tandas hasta maxFiles y, si aun así no hay nada, consulta el índice del aplicativo.
   * El generador no la usa (conserva su presupuesto y tiempos).
   */
  searchOptions: CodeSearchOptions = { thorough: false, maxFiles: 900, fallbackToApp: false };
  private readonly tools: CodeAgentTools;
  private readonly evidence: CodeEvidenceLoader;

  constructor(private gateway: CodeAgentGateway) {
    this.tools = new CodeAgentTools(gateway, () => this.searchOptions);
    this.evidence = new CodeEvidenceLoader(gateway, this.tools);
  }

  /**
   * Prepara el acceso al código de la HU (PRs/commits vinculados, ramas o rama manual) sin llamar a la IA.
   * Lo usan la exploración del generador y el agente de preguntas de la HU (que llama a las mismas herramientas).
   * Con `preloadDiffs: false` (agentes de preguntas) no baja los diffs de todos los archivos: el agente
   * pide solo los que necesita con diff_file.
   */
  async openSession(
    input: CodeExplorationInput,
    emit: (event: CodeAgentEvent) => void,
    { preloadDiffs = true }: { preloadDiffs?: boolean } = {},
  ): Promise<CodeSession> {
    const keywords = extractKeywords(`${input.description}\n${input.acceptanceCriteria}\n${input.userRequest}`);

    // 1) Fuente de evidencia más precisa disponible: PRs/commits de la HU → diff de rama → rama completa.
    const workspaces = await this.evidence.loadWorkItemWorkspaces(input.workItemId, emit, keywords);
    let source: CodeEvidenceSource;
    let primaryRef: RepoRef;
    let repoLabel: string;
    let changesBlock: string;
    let branchDiff: AzureBranchDiff | null = null;
    let versionKey: string;

    if (workspaces.length > 0) {
      source = 'changeset';
      primaryRef = workspaces[0].ref;
      repoLabel = workspaces.map((ws) => ws.name).join(', ');
      versionKey = workspaces.map((ws) => ws.ref.commit).join(',');
      const evidence = preloadDiffs
        ? await this.evidence.buildChangesetBlock(workspaces, keywords, emit)
        : { block: '', frontScreenPaths: [], frontScreenRepo: new Map<string, string>() };
      changesBlock = evidence.block;
      this.frontScreenPaths = evidence.frontScreenPaths;
      this.frontScreenRepo = evidence.frontScreenRepo;
      this.frontReminderSent = false;
      this.rulesReminderSent = false;
    } else {
      const target = input.target;
      if (!target) {
        throw new Error('La HU no tiene PRs/commits vinculados. Selecciona repositorio y rama para explorar.');
      }
      primaryRef = { project: target.project, repositoryId: target.repositoryId, branch: target.branch };
      repoLabel = `${target.repositoryName} (rama ${target.branch}${target.scopePath && target.scopePath !== '/' ? `, alcance ${target.scopePath}` : ''})`;
      versionKey = target.commitId;
      branchDiff = await this.evidence.loadBranchDiff(primaryRef, target.baseBranch, target.scopePath, emit);
      source = branchDiff && branchDiff.changes.length > 0 ? 'branch-diff' : 'full';
      changesBlock = buildBranchChangesSummary(
        branchDiff,
        target.baseBranch,
        rankFiles(
          (branchDiff?.changes || []).map((c) => c.path),
          keywords,
        ),
      );
    }

    // 2) Árbol del repositorio principal (para list_files / search_code).
    const scopePath = (source !== 'changeset' && input.target?.scopePath) || '/';
    emit({ type: 'progress', message: 'Descargando árbol de archivos…' });
    const tree = await this.gateway.getTree(primaryRef, scopePath);
    // Con cambios en varios repos, list_files y search_code recorren el árbol de cada uno (no solo el principal).
    const repoTrees = await this.loadRepoTrees(workspaces, tree.files, keywords, primaryRef);
    const changedPaths = new Set<string>([
      ...workspaces.flatMap((ws) => ws.files.map((file) => file.path)),
      ...(branchDiff?.changes || []).map((change) => change.path),
    ]);
    this.changedPaths = Array.from(changedPaths);
    const rankedFiles = [
      ...rankFiles(
        tree.files.filter((path) => changedPaths.has(path)),
        keywords,
      ),
      ...rankFiles(
        tree.files.filter((path) => !changedPaths.has(path)),
        keywords,
      ),
    ];

    const appScope = resolveAppScope(
      primaryRef,
      workspaces.map((ws) => ws.name).concat(input.target?.repositoryName || []),
    );
    this.appScope = appScope;
    this.tools.resetAppSearches();
    return {
      primaryRef,
      workspaces,
      branchDiff,
      treeFiles: tree.files,
      treeTruncated: !!tree.truncated,
      repoTrees,
      rankedFiles,
      changesBlock,
      repoLabel,
      source,
      versionKey,
      appScope,
      changeNotes: this.evidence.notes,
    };
  }

  /** Sesión sin repo ni HU: solo search_app en los repos del aplicativo y leer los archivos que esta muestre. */
  openAppSession(project: string, repoNames: string[]): CodeSession {
    const primaryRef: RepoRef = { project, repositoryId: '', branch: '' };
    const appScope = resolveAppScope(primaryRef, repoNames);
    this.appScope = appScope;
    this.tools.resetAppSearches();
    return {
      primaryRef,
      workspaces: [],
      branchDiff: null,
      treeFiles: [],
      treeTruncated: false,
      repoTrees: [],
      rankedFiles: [],
      changesBlock: '',
      repoLabel: 'repos del aplicativo',
      source: 'full',
      versionKey: '',
      appScope,
      changeNotes: [],
    };
  }

  /** Ejecuta una herramienta de código (diff_file, read_files, search_code, search_app, list_files) sobre la sesión. */
  runTool(
    session: CodeSession,
    name: string,
    args: unknown,
    filesReviewed: Set<string>,
    emit: (event: CodeAgentEvent) => void,
  ): Promise<string> {
    return this.executeTool(name, args as ToolArgs, { ...session, filesReviewed, emit });
  }

  async run(
    request: CodeExplorationInput,
    emit: (event: CodeAgentEvent) => void,
    isCancelled: () => boolean = () => false,
  ): Promise<CodeAgentResult | null> {
    const startedAt = Date.now();
    this.tools.reset();
    const session = await this.openSession(request, emit);
    if (isCancelled()) return null;
    const input = { ...request, acceptanceCriteria: (await request.numberedCriteria) ?? request.acceptanceCriteria };
    if (isCancelled()) return null;
    const {
      primaryRef,
      workspaces,
      branchDiff,
      treeFiles,
      repoTrees,
      rankedFiles,
      changesBlock,
      repoLabel,
      source,
      appScope,
    } = session;
    const tree = { files: treeFiles, truncated: session.treeTruncated };
    const located = await this.locateQuotedTexts(input.acceptanceCriteria, emit);

    const messages: ChatMessage[] = [
      { role: 'system', content: CODE_AGENT_PROMPTS.SYSTEM(input.mode, CODE_AGENT_BUDGET.maxSteps, source) },
      {
        role: 'user',
        content: CODE_AGENT_PROMPTS.USER(
          input.description,
          input.acceptanceCriteria,
          input.userRequest,
          repoLabel,
          [changesBlock, located].filter(Boolean).join('\n\n'),
          buildTreeSummary(rankedFiles, tree.truncated, source === 'changeset'),
        ),
      },
    ];

    const filesReviewed = new Set<string>(
      workspaces
        .flatMap((ws) => ws.files.map((file) => file.path))
        .filter((path) => changesBlock.includes(`=== ${path}`)),
    );
    // Los diffs precargados ya van en el prompt: no consumen el cupo de archivos que el agente lee con herramientas.
    const preloadedCount = filesReviewed.size;

    const { runCodeContextGraph } = await import('./code-context-graph');
    const explored = await runCodeContextGraph(messages, {
      llm: (sent, options) => this.gateway.llm(sent, options),
      // El tiempo del agente cuenta desde aquí: descargar una HU grande no le quita pasos.
      startedAt: Date.now(),
      filesReviewed,
      preloadedCount,
      runTool: (name, args) =>
        this.executeTool(name, args, {
          primaryRef,
          workspaces,
          branchDiff,
          treeFiles: tree.files,
          rankedFiles,
          repoTrees,
          filesReviewed,
          emit,
          appScope,
        }),
      frontReminder: () => {
        const pendingScreens = this.pendingFrontScreens(filesReviewed);
        if (!pendingScreens.length || this.frontReminderSent) return null;
        // Una sola vez: la HU cambió la pantalla y el agente no la revisó (los pasos E2E salen de ahí).
        this.frontReminderSent = true;
        return CODE_AGENT_PROMPTS.FRONT_PENDING(
          pendingScreens.map((path) =>
            this.frontScreenRepo.get(path) ? `${path} (repo ${this.frontScreenRepo.get(path)})` : path,
          ),
        );
      },
      rulesReminder: (context) => (this.needsRulesReminder(context) ? CODE_AGENT_PROMPTS.NO_RULES : null),
      emit,
      isCancelled,
    });
    if (!explored || isCancelled()) return null;

    const { llmCalls, promptTokens, completionTokens, cachedTokens = 0 } = explored.stats;
    const stats = { llmCalls, promptTokens, completionTokens, cachedTokens, durationMs: 0 };
    await this.evidence.loadMissingDiffs(workspaces, citedChangedPaths(explored.context, this.changedPaths));
    return this.finalize(explored.context, input, emit, isCancelled, filesReviewed, session, stats, startedAt);
  }

  /** Receta de datos: parte de los archivos que cita el contexto y lee los de la HU en su propia versión. */
  private buildRecipe(
    context: string,
    input: CodeExplorationInput,
    session: CodeSession,
    filesReviewed: Set<string>,
    emit: (event: CodeAgentEvent) => void,
    isCancelled: () => boolean,
    stats: CodeAgentResult['stats'],
  ): Promise<string> {
    const manualRepo = session.workspaces.length ? '' : (input.target?.repositoryName ?? '');
    const repoOf = (path: string) =>
      session.workspaces.find((ws) => ws.files.some((file) => file.path === path))?.name || manualRepo;
    const knownFiles = [...filesReviewed]
      .filter((path) => context.includes(path.split('/').pop() || path))
      .map((path) => (path.startsWith('/') && repoOf(path) ? `${repoOf(path)}:${path}` : path));
    const readFile = (repo: string, path: string, start_line: number, end_line: number) =>
      this.executeTool(
        'read_files',
        { ...(repo === manualRepo ? {} : { repo }), files: [{ path, start_line, end_line }] },
        { ...session, filesReviewed: new Set<string>(), emit: () => undefined },
      );
    return buildDataRecipe(
      {
        gateway: this.gateway,
        scope: this.appScope,
        searchApp: (...args) => this.searchAppCached(...args),
        readFile,
        knownFiles,
      },
      context,
      input,
      emit,
      isCancelled,
      stats,
    ).catch(() => '');
  }

  /**
   * Ubica en el aplicativo los textos de pantalla que piden los criterios. Lo que ya existía no está en los
   * cambios de la HU, y sin esta pista el agente lo daba por "SIN EVIDENCIA" sin haberlo buscado.
   */
  private async locateQuotedTexts(criteria: string, emit: (event: CodeAgentEvent) => void): Promise<string> {
    const terms = quotedTexts(criteria || '', CODE_AGENT_BUDGET.quotedTexts);
    const scope = this.appScope;
    if (!terms.length || !scope || !this.gateway.searchApp) return '';
    emit({ type: 'tool', message: `🌐 Ubicando ${terms.length} texto(s) de los criterios en el aplicativo…` });
    const batches = [terms.slice(0, 4), terms.slice(4)].filter((batch) => batch.length);
    const found = await Promise.all(
      batches.map((batch) => this.searchAppCached(scope.projectId, scope.repoPrefixes, batch).catch(() => null)),
    );
    const matches = found.flatMap((result) => result?.matches ?? []).filter((match) => !TEST_FILE.test(match.path));
    const lines = terms.flatMap((term) =>
      matches
        .filter((match) => match.text.toLowerCase().includes(term.toLowerCase()))
        .slice(0, CODE_AGENT_BUDGET.quotedTextMatches)
        .map((match) => `- “${term}” → ${match.repositoryName}:${match.path}:${match.line}: ${match.text.trim()}`),
    );
    return lines.length ? CODE_AGENT_PROMPTS.LOCATED_TEXTS(lines) : '';
  }

  /**
   * Una sola vez por corrida: el agente quiso terminar sin ninguna regla RT (p. ej. un modelo liviano
   * que cierra en el primer paso) habiendo diffs de la HU. Sin reglas, el contraste da todo "SIN EVIDENCIA".
   */
  private rulesReminderSent = false;
  private needsRulesReminder(context: string): boolean {
    if (this.rulesReminderSent || !this.tools.seenDiffs.size) return false;
    if (/\[RT-\d+\]/.test(context)) return false;
    this.rulesReminderSent = true;
    return true;
  }

  /** Archivos de pantalla de la HU que el agente no ha visto (ni precargados ni leídos con diff_file/read_files). */
  private pendingFrontScreens(filesReviewed: Set<string>): string[] {
    // seenDiffs no sirve aquí: guarda también los diffs descargados que no se precargaron en el prompt.
    return this.frontScreenPaths.filter((path) => !filesReviewed.has(path));
  }

  /**
   * Cierra la corrida: corrige (CAMBIO HU)/(EXISTENTE) con los diffs y, con
   * criterios, un juez contrasta criterios ↔ reglas literales en una llamada
   * corta (sin el historial de exploración) y se arma la matriz final.
   */
  private async finalize(
    agentContext: string,
    input: CodeExplorationInput,
    emit: (event: CodeAgentEvent) => void,
    isCancelled: () => boolean,
    filesReviewed: Set<string>,
    session: CodeSession,
    stats: CodeAgentResult['stats'],
    startedAt: number,
  ): Promise<CodeAgentResult | null> {
    let context = validateEquivalences(
      this.changedPaths.length
        ? reconcileChangeLabels(agentContext, this.changedPaths, this.tools.seenDiffs)
        : agentContext,
    );
    const judgeFactsSource = context;
    const recipeTask = this.buildRecipe(context, input, session, filesReviewed, emit, isCancelled, stats);

    if (input.mode === 'criteria-code' && input.acceptanceCriteria?.trim()) {
      emit({ type: 'progress', message: 'Contrastando criterios con el código…' });
      const judgeMessages: ChatMessage[] = [
        { role: 'system', content: CODE_AGENT_PROMPTS.JUDGE_SYSTEM },
        {
          role: 'user',
          content: CODE_AGENT_PROMPTS.JUDGE_USER(input.description, input.acceptanceCriteria, judgeFacts(context)),
        },
      ];
      let quotaReached = false;
      const verdicts = await Promise.all(
        Array.from({ length: CODE_AGENT_BUDGET.judgeVotes }, () =>
          this.gateway.llm(judgeMessages, { tools: [], forceFinish: false }).catch((error: unknown) => {
            quotaReached ||= isQuotaError(error);
            return null;
          }),
        ),
      );
      const outputs: string[] = [];
      for (const verdict of verdicts) {
        if (!verdict) continue;
        stats.llmCalls++;
        stats.promptTokens += verdict.usage?.prompt_tokens || 0;
        stats.completionTokens += verdict.usage?.completion_tokens || 0;
        stats.cachedTokens += verdict.usage?.prompt_cache_hit_tokens || 0;
        outputs.push(verdict.message.content || '');
      }
      if (isCancelled()) return null;
      if (!outputs.length && !quotaReached) {
        // Con muchos criterios la respuesta completa (Análisis + Cobertura) no alcanza a llegar antes del
        // límite de tiempo: un intento compacto, solo con la cobertura.
        emit({ type: 'progress', message: 'El contraste no respondió a tiempo: se repite en formato compacto…' });
        const compact = await this.gateway
          .llm(
            [
              judgeMessages[0],
              {
                role: 'user',
                content: `${judgeMessages[1].content}\n\nRESPONDE EN FORMATO COMPACTO: omite la sección "## Análisis" y escribe solo "## Cobertura de criterios en el código", con Detalle de máximo 1 línea por criterio.`,
              },
            ],
            { tools: [], forceFinish: false },
          )
          .catch(() => null);
        if (compact?.message?.content) {
          stats.llmCalls++;
          stats.promptTokens += compact.usage?.prompt_tokens || 0;
          stats.completionTokens += compact.usage?.completion_tokens || 0;
          outputs.push(compact.message.content);
        }
      }
      if (isCancelled()) return null;
      if (!outputs.length) {
        // Lo leído del código sigue siendo útil para generar: se conserva sin la matriz de cobertura.
        emit({
          type: 'tool',
          message:
            '⚠️ No fue posible contrastar los criterios con el código: se usa el contexto técnico sin la matriz de cobertura.',
        });
        context = replaceSection(context, 'Receta de datos', await recipeTask);
      } else {
        context = buildCriteriaContext(
          replaceSection(context, 'Receta de datos', await recipeTask),
          mergeJudgeVotes(outputs),
        );
      }
    } else {
      context = replaceSection(context, 'Receta de datos', await recipeTask);
    }
    if (isCancelled()) return null;

    stats.durationMs = Date.now() - startedAt;
    return {
      context,
      facts: judgeFactsSource,
      filesReviewed: Array.from(filesReviewed),
      versionKey: session.versionKey,
      stats,
    };
  }

  private executeTool(name: string, args: ToolArgs, ctx: ToolContext): Promise<string> {
    return this.tools.executeTool(name, args, ctx);
  }

  private searchAppCached(...args: Parameters<CodeAgentTools['searchAppCached']>) {
    return this.tools.searchAppCached(...args);
  }

  private loadRepoTrees(...args: Parameters<CodeAgentTools['loadRepoTrees']>): Promise<RepoTree[]> {
    return this.tools.loadRepoTrees(...args);
  }
}
