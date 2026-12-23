import { isQuotaError } from './ai-quota';
import { CODE_AGENT_PROMPTS, CODE_AGENT_TOOLS, type CodeEvidenceSource } from '../config/code-agent-prompts.config';
import type {
  AzureBranchDiff,
  AzureFileDiff,
  CodeAgentEvent,
  CodeExplorationInput,
  WorkItemChangeGroup,
} from '@shared/models/code-agent.model';
import {
  buildCriteriaContext,
  compactOldToolResults,
  judgeFacts,
  mergeJudgeVotes,
  reconcileChangeLabels,
  replaceSection,
  validateEquivalences,
} from './code-agent-context.utils';
import {
  BUILD_FILE,
  TEST_FILE,
  buildBranchChangesSummary,
  buildTreeSummary,
  codeLayer,
  extractKeywords,
  isFrontScreenFile,
  mapLimit,
  normalizePrefix,
  parseArgs,
  pickPreloadedDiffs,
  rankFiles,
  resolveAppScope,
  type CodeLayer,
} from './code-agent-files.utils';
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
  type ToolErrorLike,
  type Workspace,
} from './code-agent-types';

export * from './code-agent-context.utils';
export * from './code-agent-files.utils';
export * from './code-agent-types';

/**
 * Ciclo del Agente de exploración de código, sin dependencias de Angular.
 * Lo usa CodeExplorerAgentService en la app y el arnés de pruebas en Node,
 * así ambos ejecutan exactamente la misma lógica.
 */

const CODE_AGENT_PROMPTS_NO_RULES = `Aún no terminas: tu contexto técnico no trae ninguna regla en "## Reglas del código" y la HU sí tiene cambios de código (los DIFFS precargados). Revisa los diffs (usa diff_file en los archivos de casos de uso, validaciones, mensajes y consultas) y extrae para cada criterio la regla con su fragmento literal y su ruta:línea ([RT-01], [RT-02]…). Luego llama a finish con el contexto completo, con todas las secciones.`;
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

  constructor(private gateway: CodeAgentGateway) {
    this.tools = new CodeAgentTools(gateway, () => this.searchOptions);
  }

  /**
   * Prepara el acceso al código de la HU (PRs/commits vinculados, ramas o rama manual) sin llamar a la IA.
   * Lo usan la exploración del generador y el agente de preguntas de la HU (que llama a las mismas herramientas).
   */
  async openSession(input: CodeExplorationInput, emit: (event: CodeAgentEvent) => void): Promise<CodeSession> {
    const keywords = extractKeywords(`${input.description}\n${input.acceptanceCriteria}\n${input.userRequest}`);

    // 1) Fuente de evidencia más precisa disponible: PRs/commits de la HU → diff de rama → rama completa.
    const workspaces = await this.loadWorkItemWorkspaces(input.workItemId, emit, keywords);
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
      changesBlock = await this.buildChangesetBlock(workspaces, keywords, emit);
    } else {
      const target = input.target;
      if (!target) {
        throw new Error('La HU no tiene PRs/commits vinculados. Selecciona repositorio y rama para explorar.');
      }
      primaryRef = { project: target.project, repositoryId: target.repositoryId, branch: target.branch };
      repoLabel = `${target.repositoryName} (rama ${target.branch}${target.scopePath && target.scopePath !== '/' ? `, alcance ${target.scopePath}` : ''})`;
      versionKey = target.commitId;
      branchDiff = await this.loadBranchDiff(primaryRef, target.baseBranch, target.scopePath, emit);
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
    input: CodeExplorationInput,
    emit: (event: CodeAgentEvent) => void,
    isCancelled: () => boolean = () => false,
  ): Promise<CodeAgentResult | null> {
    const startedAt = Date.now();
    this.tools.reset();
    const stats = { llmCalls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, durationMs: 0 };
    const session = await this.openSession(input, emit);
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
      versionKey,
      appScope,
    } = session;
    const tree = { files: treeFiles, truncated: session.treeTruncated };

    const messages: ChatMessage[] = [
      { role: 'system', content: CODE_AGENT_PROMPTS.SYSTEM(input.mode, CODE_AGENT_BUDGET.maxSteps, source) },
      {
        role: 'user',
        content: CODE_AGENT_PROMPTS.USER(
          input.description,
          input.acceptanceCriteria,
          input.userRequest,
          repoLabel,
          changesBlock,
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
    let toolOutputChars = 0;

    for (let step = 1; step <= CODE_AGENT_BUDGET.maxSteps + 1; step++) {
      if (isCancelled()) return null;

      const overBudget =
        step > CODE_AGENT_BUDGET.maxSteps ||
        Date.now() - startedAt > CODE_AGENT_BUDGET.maxDurationMs ||
        toolOutputChars > CODE_AGENT_BUDGET.maxToolOutputChars ||
        filesReviewed.size - preloadedCount >= CODE_AGENT_BUDGET.maxFilesRead;

      if (overBudget) {
        messages.push({ role: 'user', content: CODE_AGENT_PROMPTS.FORCE_FINISH });
      }

      emit({ type: 'progress', message: overBudget ? 'Sintetizando contexto técnico…' : `Paso ${step}: analizando…` });
      const { message: reply, usage } = await this.gateway.llm(compactOldToolResults(messages), {
        tools: CODE_AGENT_TOOLS,
        forceFinish: overBudget,
      });
      stats.llmCalls++;
      stats.promptTokens += usage?.prompt_tokens || 0;
      stats.completionTokens += usage?.completion_tokens || 0;
      stats.cachedTokens += usage?.prompt_cache_hit_tokens || 0;

      const toolCalls = (reply.tool_calls || []).filter((call) => call?.function?.name);

      // Sin herramientas: el modelo respondió en texto → se toma como contexto final.
      if (toolCalls.length === 0) {
        const text = (reply.content || '').trim();
        if (!text) throw new Error('El agente no devolvió contexto técnico. Intenta de nuevo.');
        if (!overBudget && this.needsRulesReminder(text)) {
          messages.push({ role: 'assistant', content: text });
          messages.push({ role: 'user', content: CODE_AGENT_PROMPTS_NO_RULES });
          continue;
        }
        return this.finalize(text, input, emit, isCancelled, filesReviewed, versionKey, stats, startedAt);
      }

      messages.push({
        role: 'assistant',
        content: reply.content || '',
        tool_calls: toolCalls,
        ...(reply.reasoning_content ? { reasoning_content: reply.reasoning_content } : {}),
      });

      for (const call of toolCalls) {
        const args = parseArgs(call.function.arguments);

        if (call.function.name === 'finish') {
          const context = String(args.technical_context || '').trim();
          const pendingScreens = this.pendingFrontScreens(filesReviewed);
          if (context && !overBudget && pendingScreens.length && !this.frontReminderSent) {
            // Una sola vez: la HU cambió la pantalla y el agente no la revisó (los pasos E2E salen de ahí).
            this.frontReminderSent = true;
            emit({ type: 'tool', message: '🖥️ Revisando la pantalla de la HU antes de terminar…' });
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: CODE_AGENT_PROMPTS.FRONT_PENDING(
                pendingScreens.map((path) =>
                  this.frontScreenRepo.get(path) ? `${path} (repo ${this.frontScreenRepo.get(path)})` : path,
                ),
              ),
            });
            continue;
          }
          if (context && !overBudget && this.needsRulesReminder(context)) {
            emit({
              type: 'tool',
              message: '🔁 El contexto no trae reglas del código: se pide revisar los diffs antes de terminar…',
            });
            messages.push({ role: 'tool', tool_call_id: call.id, content: CODE_AGENT_PROMPTS_NO_RULES });
            continue;
          }
          if (context)
            return this.finalize(context, input, emit, isCancelled, filesReviewed, versionKey, stats, startedAt);
        }

        const result = overBudget
          ? 'Presupuesto agotado. Llama a finish ahora.'
          : await this.executeTool(call.function.name, args, {
              primaryRef,
              workspaces,
              branchDiff,
              treeFiles: tree.files,
              rankedFiles,
              repoTrees,
              filesReviewed,
              emit,
              appScope,
            });

        const clipped =
          result.length > CODE_AGENT_BUDGET.maxToolResultChars
            ? `${result.slice(0, CODE_AGENT_BUDGET.maxToolResultChars)}\n…[resultado truncado]`
            : result;
        toolOutputChars += clipped.length;
        messages.push({ role: 'tool', tool_call_id: call.id, content: clipped });
      }
    }

    throw new Error('El agente no logró completar la exploración dentro del presupuesto.');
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
    versionKey: string,
    stats: CodeAgentResult['stats'],
    startedAt: number,
  ): Promise<CodeAgentResult | null> {
    let context = validateEquivalences(
      this.changedPaths.length
        ? reconcileChangeLabels(agentContext, this.changedPaths, this.tools.seenDiffs)
        : agentContext,
    );
    const judgeFactsSource = context;
    const recipeTask = buildDataRecipe(
      { gateway: this.gateway, scope: this.appScope, searchApp: (...args) => this.searchAppCached(...args) },
      context,
      input,
      emit,
      isCancelled,
      stats,
    ).catch(() => '');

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
    return { context, facts: judgeFactsSource, filesReviewed: Array.from(filesReviewed), versionKey, stats };
  }

  // ---------------------------------------------------------------------------
  // Fuentes de evidencia
  // ---------------------------------------------------------------------------

  /** Máximo de archivos que se analizan de una rama elegida a mano (suele traer trabajo de otras HUs). */
  private static readonly MAX_BRANCH_FILES = 60;

  private async loadWorkItemWorkspaces(
    workItemId: number | undefined,
    emit: (event: CodeAgentEvent) => void,
    keywords: string[] = [],
  ): Promise<Workspace[]> {
    if (!workItemId || !Number.isInteger(workItemId) || workItemId <= 0) return [];
    emit({ type: 'progress', message: `Buscando PRs y commits vinculados a la HU ${workItemId}…` });
    try {
      const changes = await this.gateway.getWorkItemChanges(workItemId);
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
    const max = CodeAgentRunner.MAX_BRANCH_FILES;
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
  private async buildChangesetBlock(
    workspaces: Workspace[],
    keywords: string[],
    emit: (event: CodeAgentEvent) => void,
  ): Promise<string> {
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
    this.frontScreenPaths = frontScreens.map((entry) => entry.file.path);
    this.frontScreenRepo = new Map(frontScreens.map((entry) => [entry.file.path, entry.ws.name]));
    this.frontReminderSent = false;
    this.rulesReminderSent = false;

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

    return [
      'CAMBIOS DE CÓDIGO DE LA HU (PRs/commits vinculados en Azure Boards; es exactamente lo que se construyó para esta HU):',
      header,
      layersLine ? `\nCAPAS QUE CAMBIÓ LA HU: ${layersLine}.` : '',
      this.frontScreenPaths.length
        ? `ARCHIVOS DE PANTALLA DE LA HU (revísalos antes de finish; la pantalla nueva solo existe en estos cambios, no en la rama principal que consulta search_app):\n${this.frontScreenPaths.map((path) => `- ${path}`).join('\n')}`
        : '',
      '',
      inlined.length
        ? `DIFFS (líneas "+" agregadas, "-" eliminadas, espacios normalizados):\n\n${inlined.join('\n\n')}`
        : '',
      listed.length ? `\nOTROS ARCHIVOS CAMBIADOS (no precargados):\n${listed.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private async loadBranchDiff(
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
