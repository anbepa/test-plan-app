import { isQuotaError } from './ai-quota';
import { CODE_AGENT_PROMPTS, CODE_AGENT_TOOLS, type CodeEvidenceSource } from '../config/code-agent-prompts.config';
import type { AzureBranchDiff, CodeAgentEvent, CodeExplorationInput } from '@shared/models/code-agent.model';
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
  buildBranchChangesSummary,
  buildTreeSummary,
  extractKeywords,
  parseArgs,
  rankFiles,
  resolveAppScope,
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
