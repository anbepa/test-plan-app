import {
  CODE_AGENT_PROMPTS,
  CODE_AGENT_TOOLS,
  CodeEvidenceSource,
  DATA_RECIPE_PROMPTS,
  DATA_RECIPE_TOOLS,
} from '../config/code-agent-prompts.config';
import type {
  AzureAppSearchResult,
  AzureBranchChange,
  AzureBranchDiff,
  AzureFileDiff,
  AzureRepoFile,
  AzureRepoFileRequest,
  AzureRepoSearchResult,
  AzureRepoTree,
  CodeAgentEvent,
  CodeExplorationInput,
  FileDiffSegments,
  WorkItemChangedFile,
  WorkItemChangeGroup,
  WorkItemChanges,
} from '@shared/models/code-agent.model';

/**
 * Ciclo del Agente de exploración de código, sin dependencias de Angular.
 * Lo usa CodeExplorerAgentService en la app y el arnés de pruebas en Node,
 * así ambos ejecutan exactamente la misma lógica.
 */

const CODE_AGENT_PROMPTS_NO_RULES = `Aún no terminas: tu contexto técnico no trae ninguna regla en "## Reglas del código" y la HU sí tiene cambios de código (los DIFFS precargados). Revisa los diffs (usa diff_file en los archivos de casos de uso, validaciones, mensajes y consultas) y extrae para cada criterio la regla con su fragmento literal y su ruta:línea ([RT-01], [RT-02]…). Luego llama a finish con el contexto completo, con todas las secciones.`;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** Razonamiento del modelo (DeepSeek con thinking): debe reenviarse durante el ciclo de herramientas. */
  reasoning_content?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface LlmUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
  /** OpenAI / GitHub Models: tokens del prompt leídos de la caché. */
  prompt_tokens_details?: { cached_tokens?: number };
}

/** Versión a leer: rama o commit exacto. */
export interface RepoRef {
  project: string;
  repositoryId: string;
  branch?: string;
  commit?: string;
}

export interface CodeAgentGateway {
  /** finishTool: herramienta que se fuerza al agotar el presupuesto (por defecto "finish"). */
  llm(
    messages: ChatMessage[],
    options: { tools: unknown[]; forceFinish: boolean; finishTool?: string },
  ): Promise<{ message: ChatMessage; usage?: LlmUsage }>;
  getWorkItemChanges(workItemId: number): Promise<WorkItemChanges>;
  getTree(ref: RepoRef, scopePath: string): Promise<AzureRepoTree>;
  readFiles(ref: RepoRef, files: AzureRepoFileRequest[]): Promise<AzureRepoFile[]>;
  search(ref: RepoRef, terms: string[], paths: string[]): Promise<AzureRepoSearchResult>;
  getBranchDiff(ref: RepoRef, baseBranch: string): Promise<AzureBranchDiff>;
  getFileDiff(
    ref: RepoRef,
    change: AzureBranchChange,
    baseCommit: string,
    targetCommit: string,
    segments?: FileDiffSegments,
  ): Promise<AzureFileDiff>;
  /**
   * Límites de search_code del origen (opcional). GitHub busca sobre una sola descarga del repo,
   * así que acepta todas las rutas en una llamada; Azure lee archivo por archivo (lotes de 30).
   */
  searchLimits?(): { batchSize: number; maxFiles: number } | null;
  /** Búsqueda en todos los repos del aplicativo (opcional: sin ella, search_app no está disponible). */
  searchApp?(projectId: string, repoPrefixes: string[], terms: string[]): Promise<AzureAppSearchResult>;
}

/** Repos del mismo aplicativo: comparten el prefijo del nombre (p. ej. "APP001_" en APP001_ms_pagos, APP001_Front). */
interface AppScope {
  projectId: string;
  repoPrefixes: string[];
}

/** Argumentos de una herramienta tal como los envía el modelo (JSON sin validar). */
interface ToolArgs {
  repo?: unknown;
  path?: unknown;
  path_prefix?: unknown;
  contains?: unknown;
  terms?: unknown;
  files?: unknown;
  start_line?: unknown;
  end_line?: unknown;
  recipe?: unknown;
  technical_context?: unknown;
}

/** Archivo pedido en "files" de read_files (sin validar). */
interface ToolFileArg {
  path?: unknown;
  start_line?: unknown;
  end_line?: unknown;
}

/** Error de herramienta o de HTTP (HttpErrorResponse, Error o el cuerpo del backend). */
interface ToolErrorLike {
  status?: number;
  message?: string;
  error?: { message?: string };
}

export interface CodeAgentResult {
  context: string;
  /** Hechos del agente (reglas con código literal) antes del juez. */
  facts?: string;
  filesReviewed: string[];
  /** Commit(s) analizados. */
  versionKey: string;
  stats: { llmCalls: number; promptTokens: number; completionTokens: number; cachedTokens: number; durationMs: number };
}

/** Presupuesto del agente: mantiene tiempo y tokens acotados. */
export const CODE_AGENT_BUDGET = {
  maxSteps: 10,
  maxFilesRead: 24,
  maxToolOutputChars: 90_000,
  maxToolResultChars: 24_000,
  maxDurationMs: 240_000,
  treeListingLimit: 250,
  branchChangesListingLimit: 80,
  /** Diffs que se envían de entrada (sin gastar pasos del agente). */
  preloadDiffChars: 28_000,
  diffConcurrency: 4,
  /** search_code: archivos por búsqueda (en lotes paralelos del tamaño que acepta el backend). */
  maxSearchFiles: 150,
  searchBatchSize: 30,
  maxSearchMatches: 80,
  /** Jueces en paralelo (criterios ↔ código): el estado de cada criterio se decide por mayoría. */
  // 2 votos (antes 3): la llamada va a temperatura 0, así que el tercer voto casi siempre repetía el veredicto.
  judgeVotes: 2,
  /** Receta de datos: pasos del sub-agente que busca cómo se crea cada dato (corre junto al juez). */
  recipeSteps: 5,
  /** search_app del agente principal: lo que no aparece en 4 búsquedas rara vez aparece en la 9.ª (cada paso reenvía todo el historial). */
  maxAppSearches: 4,
};

const STOPWORDS = new Set([
  'para',
  'como',
  'quiero',
  'poder',
  'desde',
  'hasta',
  'cuando',
  'donde',
  'debe',
  'deben',
  'sistema',
  'usuario',
  'usuarios',
  'entonces',
  'dado',
  'que',
  'una',
  'uno',
  'unos',
  'unas',
  'este',
  'esta',
  'estos',
  'estas',
  'con',
  'sin',
  'por',
  'los',
  'las',
  'del',
  'sus',
  'mas',
  'más',
  'sea',
  'ser',
  'esto',
  'cada',
  'todo',
  'todos',
  'toda',
  'todas',
  'otro',
  'otra',
  'pero',
  'tambien',
  'también',
  'tiene',
  'tener',
  'hace',
  'dentro',
  'sobre',
  'entre',
  'mediante',
  'según',
  'segun',
  'pantalla',
  'opcion',
  'opción',
  'campo',
  'campos',
  'requiere',
  'requiero',
  'realizar',
  'manera',
  'forma',
  'deben',
  'debera',
  'deberá',
  'momento',
  'correspondiente',
  'with',
  'that',
  'this',
  'from',
  'when',
  'then',
  'should',
  'user',
  'given',
]);

const SOURCE_HINTS =
  /(controller|service|handler|validator|validation|rule|usecase|use-case|component|model|entity|dto|repository|adapter|resolver|router|routes|api|command|query|schema|policy|guard|spec|test)/i;
const TEST_FILE = /(^|\/)(test|tests|__tests__|spec)(\/|$)|\.(spec|test)\.|Test\.(java|kt|cs)$|Tests?\.(cs|py)$/i;
const BUILD_FILE =
  /(^|\/)(build\.gradle|settings\.gradle|pom\.xml|package\.json|.*\.csproj|.*\.ya?ml|.*\.properties|dockerfile|.*\.sh)$/i;

/** Capa de un archivo cambiado: la HU puede tocar pantalla (front), servicios (back) y base de datos (bd). */
export type CodeLayer = 'front' | 'back' | 'bd';
const DB_FILE = /\.sql$|(^|\/)(migrations?|liquibase|flyway|changelog|db|database)\//i;
const FRONT_FILE =
  /\.(html|scss|sass|css|less|tsx|jsx|vue|svelte)$|\.(component|page|view|routes|routing|module)\.(ts|js)$|(^|\/)(app\.routes|routes|menu[^/]*)\.(ts|js)$/i;
const FRONT_REPO = /front|web|portal/i;
/** Archivos de la pantalla en sí (vista, componente, rutas/menú): de ahí salen los pasos E2E. */
const FRONT_SCREEN_FILE =
  /\.html$|\.(component|page|view)\.(ts|js|tsx|jsx)$|\.(tsx|jsx|vue|svelte)$|(routes|routing|menu)[^/]*\.(ts|js)$/i;

export function codeLayer(path: string, repoName: string = ''): CodeLayer {
  if (DB_FILE.test(path)) return 'bd';
  if (FRONT_FILE.test(path)) return 'front';
  if (FRONT_REPO.test(repoName) && /\.(ts|js|tsx|jsx|json)$/i.test(path)) return 'front';
  return 'back';
}

/**
 * true si el archivo es la pantalla en sí. Con `changedPaths`, un .ts/.js cuyo
 * .html hermano también cambió es el componente de esa vista (Angular sin sufijo .component).
 */
export function isFrontScreenFile(path: string, changedPaths?: Set<string>): boolean {
  if (TEST_FILE.test(path)) return false;
  if (FRONT_SCREEN_FILE.test(path)) return true;
  return !!changedPaths && /\.(ts|js)$/i.test(path) && changedPaths.has(path.replace(/\.(ts|js)$/i, '.html'));
}

/**
 * Elige qué diffs precargar: primero reparte el presupuesto por capa (para que
 * el front o la BD de la HU no queden fuera cuando el back es grande) y luego
 * usa el sobrante en el orden global. Devuelve los índices precargados.
 */
export function pickPreloadedDiffs(items: { layer: CodeLayer; size: number }[], budget: number): Set<number> {
  const layers = Array.from(new Set(items.filter((item) => item.size > 0).map((item) => item.layer)));
  const share = layers.length ? Math.floor(budget / layers.length) : 0;
  const usedByLayer = new Map<CodeLayer, number>();
  const picked = new Set<number>();
  let used = 0;
  items.forEach((item, index) => {
    if (!item.size) return;
    const layerUsed = usedByLayer.get(item.layer) || 0;
    if (layerUsed + item.size <= share) {
      usedByLayer.set(item.layer, layerUsed + item.size);
      used += item.size;
      picked.add(index);
    }
  });
  items.forEach((item, index) => {
    if (!item.size || picked.has(index)) return;
    if (used + item.size <= budget) {
      used += item.size;
      picked.add(index);
    }
  });
  return picked;
}

interface Workspace {
  name: string;
  ref: RepoRef;
  files: WorkItemChangedFile[];
  group: WorkItemChangeGroup;
}

/** Árbol de archivos de un repo de la HU (rutas ordenadas por relevancia). */
interface RepoTree {
  name: string;
  ref: RepoRef;
  files: string[];
}

/** Acceso preparado al código de la HU: lo que necesitan las herramientas del agente. */
export interface CodeSession {
  primaryRef: RepoRef;
  workspaces: Workspace[];
  branchDiff: AzureBranchDiff | null;
  treeFiles: string[];
  treeTruncated: boolean;
  repoTrees: RepoTree[];
  rankedFiles: string[];
  changesBlock: string;
  repoLabel: string;
  source: CodeEvidenceSource;
  versionKey: string;
  appScope: AppScope | null;
}

export class CodeAgentRunner {
  /** Diffs vistos en la corrida (precargados o pedidos con diff_file), por ruta. */
  private seenDiffs = new Map<string, string>();
  /** Búsquedas en el aplicativo ya hechas en esta corrida, por término (agente y receta las comparten). */
  private appSearchCache = new Map<string, AzureAppSearchResult['matches']>();
  private changedPaths: string[] = [];
  /** Archivos de pantalla (front) que cambió la HU: el agente debe revisarlos antes de terminar. */
  private frontScreenPaths: string[] = [];
  private frontReminderSent = false;
  private frontScreenRepo = new Map<string, string>();
  private appScope: AppScope | null = null;
  private appSearches = 0;

  /**
   * Búsqueda ampliada (agente de la HU): si los archivos más afines no tienen coincidencias, sigue con los
   * siguientes en tandas hasta maxFiles y, si aun así no hay nada, consulta el índice del aplicativo.
   * El generador no la usa (conserva su presupuesto y tiempos).
   */
  searchOptions: { thorough: boolean; maxFiles: number; fallbackToApp: boolean; maxAppSearches?: number } = {
    thorough: false,
    maxFiles: 900,
    fallbackToApp: false,
  };
  /** Repos del aplicativo vistos en search_app (nombre real y rama principal), para leerlos aunque no sean de la HU. */
  private appRepos = new Map<string, { name: string; branch: string }>();
  private appTrees = new Map<string, Promise<string[]>>();

  constructor(private gateway: CodeAgentGateway) {}

  /** Una ruta puede cambiar en varias ramas destino de la HU (p. ej. release/current y trunk): se conservan todos. */
  private rememberDiff(path: string, diff: string): void {
    const previous = this.seenDiffs.get(path);
    if (previous?.includes(diff)) return;
    this.seenDiffs.set(path, previous ? `${previous}\n${diff}` : diff);
  }

  /**
   * Prepara el acceso al código de la HU (PRs/commits vinculados, ramas o rama manual) sin llamar a la IA.
   * Lo usan la exploración del generador y el agente de preguntas de la HU (que llama a las mismas herramientas).
   */
  async openSession(input: CodeExplorationInput, emit: (event: CodeAgentEvent) => void): Promise<CodeSession> {
    const keywords = this.extractKeywords(`${input.description}\n${input.acceptanceCriteria}\n${input.userRequest}`);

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
      changesBlock = this.buildBranchChangesSummary(
        branchDiff,
        target.baseBranch,
        this.rankFiles(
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
      ...this.rankFiles(
        tree.files.filter((path) => changedPaths.has(path)),
        keywords,
      ),
      ...this.rankFiles(
        tree.files.filter((path) => !changedPaths.has(path)),
        keywords,
      ),
    ];

    const appScope = resolveAppScope(
      primaryRef,
      workspaces.map((ws) => ws.name).concat(input.target?.repositoryName || []),
    );
    this.appScope = appScope;
    this.appSearches = 0;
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
    this.seenDiffs.clear();
    this.appSearchCache.clear();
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
          this.buildTreeSummary(rankedFiles, tree.truncated, source === 'changeset'),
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
        const args = this.parseArgs(call.function.arguments);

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
    if (this.rulesReminderSent || !this.seenDiffs.size) return false;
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
      this.changedPaths.length ? reconcileChangeLabels(agentContext, this.changedPaths, this.seenDiffs) : agentContext,
    );
    const judgeFactsSource = context;
    const recipeTask = this.buildDataRecipe(context, input, emit, isCancelled, stats).catch(() => '');

    if (input.mode === 'criteria-code' && input.acceptanceCriteria?.trim()) {
      emit({ type: 'progress', message: 'Contrastando criterios con el código…' });
      const judgeMessages: ChatMessage[] = [
        { role: 'system', content: CODE_AGENT_PROMPTS.JUDGE_SYSTEM },
        {
          role: 'user',
          content: CODE_AGENT_PROMPTS.JUDGE_USER(input.description, input.acceptanceCriteria, judgeFacts(context)),
        },
      ];
      const verdicts = await Promise.all(
        Array.from({ length: CODE_AGENT_BUDGET.judgeVotes }, () =>
          this.gateway.llm(judgeMessages, { tools: [], forceFinish: false }).catch(() => null),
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
      if (!outputs.length) {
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
      this.rankFiles(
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
    const rankedPaths = this.rankFiles(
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
    const diffs = await this.mapLimit(entries, CODE_AGENT_BUDGET.diffConcurrency, async ({ ws, file }) => {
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
      if (diff?.diff) this.rememberDiff(file.path, diff.diff);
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
      const prefix = this.normalizePrefix(scopePath);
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

  private buildBranchChangesSummary(diff: AzureBranchDiff | null, baseBranch: string, rankedChanged: string[]): string {
    if (!diff) {
      return 'CAMBIOS DE LA RAMA: sin comparación con rama base (se explora el código completo de la rama).';
    }
    if (diff.changes.length === 0) {
      return `CAMBIOS DE LA RAMA: ninguno de código respecto a ${baseBranch} (la HU puede estar ya integrada o no iniciada). Explora el código existente.`;
    }
    const byPath = new Map(diff.changes.map((change) => [change.path, change]));
    const shown = rankedChanged.slice(0, CODE_AGENT_BUDGET.branchChangesListingLimit);
    return [
      `CAMBIOS DE LA RAMA vs ${baseBranch} (desde el ancestro común; ${diff.aheadCount} commit(s) propios, último commit ${diff.targetCommit?.slice(0, 8)}):`,
      ...shown.map((path) => `- [${byPath.get(path)?.changeType}] ${path}`),
      diff.changes.length > shown.length ? `…y ${diff.changes.length - shown.length} archivo(s) más.` : '',
      diff.allChangesIncluded ? '' : 'Nota: la lista de cambios es parcial (rama muy grande).',
      diff.changes.length > 60
        ? 'ATENCIÓN: son demasiados archivos para una sola HU; la rama probablemente incluye trabajo ajeno. Prioriza los que coinciden con el vocabulario de la HU.'
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  // ---------------------------------------------------------------------------
  // Herramientas
  // ---------------------------------------------------------------------------

  /**
   * Sub-agente corto que completa la "Receta de datos": parte solo del flujo y
   * del borrador (no del historial de exploración), así cuesta pocos tokens.
   * Devuelve las líneas de la receta, o '' si no aporta nada nuevo.
   */
  private async buildDataRecipe(
    context: string,
    input: CodeExplorationInput,
    emit: (event: CodeAgentEvent) => void,
    isCancelled: () => boolean,
    stats: CodeAgentResult['stats'],
  ): Promise<string> {
    const scope = this.appScope;
    if (!scope || !this.gateway.searchApp) return '';
    const sections = splitSections(context);
    const flow = section(sections, /flujo de ejecución/i);
    const draft = section(sections, /receta de datos/i);
    if (!flow && !draft) return '';

    emit({ type: 'progress', message: '🧪 Armando la receta de datos de prueba…' });
    const maxSteps = CODE_AGENT_BUDGET.recipeSteps;
    const messages: ChatMessage[] = [
      { role: 'system', content: DATA_RECIPE_PROMPTS.SYSTEM(maxSteps) },
      { role: 'user', content: DATA_RECIPE_PROMPTS.USER(input.description, flow, draft) },
    ];
    // Rama principal de cada repo, según lo que devolvió search_app (para read_app_file).
    const branches = new Map<string, string>();
    const searched = new Set<string>();

    for (let step = 1; step <= maxSteps + 1; step++) {
      if (isCancelled()) return '';
      const overBudget = step > maxSteps;
      if (overBudget) messages.push({ role: 'user', content: DATA_RECIPE_PROMPTS.FORCE_FINISH });
      const { message: reply, usage } = await this.gateway.llm(messages, {
        tools: DATA_RECIPE_TOOLS,
        forceFinish: overBudget,
        finishTool: 'finish_recipe',
      });
      stats.llmCalls++;
      stats.promptTokens += usage?.prompt_tokens || 0;
      stats.completionTokens += usage?.completion_tokens || 0;
      stats.cachedTokens += usage?.prompt_cache_hit_tokens || 0;

      const toolCalls = (reply.tool_calls || []).filter((call) => call?.function?.name);
      if (!toolCalls.length) return recipeLines(reply.content || '');
      messages.push({ role: 'assistant', content: reply.content || '', tool_calls: toolCalls });

      for (const call of toolCalls) {
        const args = this.parseArgs(call.function.arguments);
        if (call.function.name === 'finish_recipe') {
          const recipe = recipeLines(String(args.recipe || ''));
          if (recipe) return recipe;
        }
        let result: string;
        try {
          if (overBudget) {
            result = 'Presupuesto agotado. Llama a finish_recipe ahora.';
          } else if (call.function.name === 'search_app') {
            const terms: string[] = (Array.isArray(args.terms) ? args.terms : [args.terms])
              .map(String)
              .filter((term: string) => term.trim().length >= 3 && !searched.has(term.toLowerCase()))
              .slice(0, 4);
            terms.forEach((term) => searched.add(term.toLowerCase()));
            if (!terms.length) {
              result = 'Esos términos ya se buscaron o son muy cortos: usa otros o llama a finish_recipe.';
            } else {
              emit({ type: 'tool', message: `🧪 Buscando “${terms.join(', ')}”` });
              const found = await this.searchAppCached(scope.projectId, scope.repoPrefixes, terms);
              found.matches.forEach((match) => match.branch && branches.set(match.repositoryName, match.branch));
              result =
                (found.matches.length
                  ? found.matches
                      .map((match) => `${match.repositoryName}:${match.path}:${match.line}: ${match.text}`)
                      .join('\n')
                  : found.limitedTerms.length < terms.length
                    ? 'Sin coincidencias en los repos del aplicativo.'
                    : '') + limitedNotice(found.limitedTerms);
            }
          } else if (call.function.name === 'read_app_file') {
            const repo = String(args.repo || '');
            const path = String(args.path || '');
            if (!repo || !path) {
              result = 'Indica repo y path tal como los mostró search_app.';
            } else {
              emit({ type: 'tool', message: `🧪 Leyendo ${path.split('/').pop()}` });
              const start = Number(args.start_line) || 1;
              const end = Number(args.end_line) || start + 120;
              const [file] = await this.gateway.readFiles(
                { project: scope.projectId, repositoryId: repo, branch: branches.get(repo) || 'trunk' },
                [{ path, startLine: start, endLine: Math.min(end, start + 200) }],
              );
              result = file?.error
                ? `ERROR: ${file.error}`
                : `=== ${repo}:${path} (líneas ${file?.startLine}-${file?.endLine}) ===\n${file?.content || ''}`;
            }
          } else {
            result = `Herramienta desconocida: ${call.function.name}`;
          }
        } catch (caught) {
          const error = caught as ToolErrorLike | null | undefined;
          result = `ERROR al ejecutar ${call.function.name}: ${error?.error?.message || error?.message || 'Error desconocido'}`;
        }
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content:
            result.length > CODE_AGENT_BUDGET.maxToolResultChars
              ? `${result.slice(0, CODE_AGENT_BUDGET.maxToolResultChars)}\n…[resultado truncado]`
              : result,
        });
      }
    }
    return '';
  }

  private async executeTool(
    name: string,
    args: ToolArgs,
    ctx: {
      primaryRef: RepoRef;
      workspaces: Workspace[];
      branchDiff: AzureBranchDiff | null;
      treeFiles: string[];
      rankedFiles: string[];
      repoTrees: RepoTree[];
      filesReviewed: Set<string>;
      emit: (event: CodeAgentEvent) => void;
      appScope: AppScope | null;
    },
  ): Promise<string> {
    const { emit, filesReviewed } = ctx;
    // Otro repo del aplicativo (no es de la HU): se lee su rama principal.
    const external = name === 'read_files' || name === 'list_files' ? this.externalAppRepo(args, ctx) : null;
    if (external) return this.runExternalTool(name, args, external, ctx);
    // Rutas con el repo delante ("REPO:/ruta", como las muestran list_files/search_code con varios repos).
    const repoFromPath = this.splitRepoPaths(args, ctx.workspaces);
    const workspace = this.resolveWorkspace(ctx.workspaces, args.repo || repoFromPath);
    const ref = workspace ? workspace.ref : ctx.primaryRef;

    try {
      switch (name) {
        case 'diff_file': {
          const requested = this.normalizePath(args.path);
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

        case 'list_files': {
          const prefix = this.normalizePrefix(args.path_prefix);
          const contains = String(args.contains || '').toLowerCase();
          const trees = this.treesFor(ctx.repoTrees, args.repo || repoFromPath);
          const multi = ctx.repoTrees.length > 1;
          const matches = trees.flatMap((repoTree) =>
            repoTree.files
              .filter(
                (path) =>
                  (!prefix || path.toLowerCase().startsWith(prefix)) &&
                  (!contains || path.toLowerCase().includes(contains)),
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

        case 'search_code': {
          const terms: string[] = (Array.isArray(args.terms) ? args.terms : [args.terms])
            .map(String)
            .filter(Boolean)
            .slice(0, 8);
          const prefix = this.normalizePrefix(args.path_prefix);
          const trees = this.treesFor(ctx.repoTrees, args.repo || repoFromPath);
          const multi = ctx.repoTrees.length > 1;
          const normalizedTerms = terms.map((term) => this.normalizeText(term));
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
            files: this.rankFiles(pool, normalizedTerms).slice(0, perRepo),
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
          if (!matches.length && this.searchOptions.thorough) {
            const ranked = pools.map(({ repoTree, pool }) => ({
              repoTree,
              files: this.rankFiles(pool, normalizedTerms),
            }));
            const step = Math.max(perRepo, 1);
            let offset = perRepo;
            while (!matches.length && searched < Math.min(poolSize, this.searchOptions.maxFiles)) {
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
          if (!matches.length && this.searchOptions.fallbackToApp && ctx.appScope && this.gateway.searchApp) {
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

        case 'read_files': {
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

        case 'finish':
          return 'El argumento "technical_context" llegó vacío. Vuelve a llamar a finish con el contexto técnico completo.';

        case 'search_app': {
          const terms: string[] = (Array.isArray(args.terms) ? args.terms : [args.terms])
            .map(String)
            .filter((term: string) => term.trim().length >= 3)
            .slice(0, 4);
          if (!ctx.appScope || !this.gateway.searchApp)
            return 'La búsqueda en el aplicativo no está disponible; usa search_code.';
          if (!terms.length) return 'Indica al menos un término de 3 o más caracteres.';
          if (++this.appSearches > (this.searchOptions.maxAppSearches ?? CODE_AGENT_BUDGET.maxAppSearches)) {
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
              ? `${result.totalCount} coincidencia(s) en el aplicativo (rama principal de cada repo); se muestran ${result.matches.length}:\n` +
                result.matches
                  .map((match) => `${match.repositoryName}:${match.path}:${match.line}: ${match.text}`)
                  .join('\n')
              : result.limitedTerms.length < terms.length
                ? 'Sin coincidencias en los repos del aplicativo.'
                : '') + limitedNotice(result.limitedTerms)
          );
        }

        default:
          return `Herramienta desconocida: ${name}`;
      }
    } catch (caught) {
      const error = caught as ToolErrorLike | null | undefined;
      const message = error?.error?.message || error?.message || 'Error desconocido';
      emit({ type: 'tool', message: `⚠️ ${name}: ${message}` });
      return `ERROR al ejecutar ${name}: ${message}`;
    }
  }

  /**
   * search_app con memoria por término dentro de la corrida: un término ya buscado (por el agente o la receta)
   * no se vuelve a pedir a GitHub. Los términos que GitHub no dejó buscar no se guardan, para reintentarlos.
   */
  private async searchAppCached(
    projectId: string,
    repoPrefixes: string[],
    terms: string[],
  ): Promise<{ totalCount: number; matches: AzureAppSearchResult['matches']; limitedTerms: string[] }> {
    const key = (term: string) => `${projectId}|${repoPrefixes.join(',')}|${term.trim().toLowerCase()}`;
    const pending = terms.filter((term) => !this.appSearchCache.has(key(term)));
    let totalCount = 0;
    let limitedTerms: string[] = [];
    if (pending.length && this.gateway.searchApp) {
      const found = await this.gateway.searchApp(projectId, repoPrefixes, pending);
      totalCount = found.totalCount;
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
      totalCount: Math.max(totalCount, matches.length),
      matches: matches.slice(0, CODE_AGENT_BUDGET.maxSearchMatches),
      limitedTerms,
    };
  }

  /** Árbol de cada repo de la HU (el principal ya descargado; los demás en paralelo). */
  private async loadRepoTrees(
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
        files: this.rankFiles(
          index === 0
            ? primaryFiles
            : (await this.gateway.getTree(ws.ref, '/').catch(() => ({ files: [] as string[] }))).files,
          keywords,
        ),
      })),
    );
  }

  private treesFor(trees: RepoTree[], repo: unknown): RepoTree[] {
    const wanted = String(repo || '')
      .trim()
      .toLowerCase();
    const match = wanted ? trees.filter((tree) => tree.name.toLowerCase() === wanted) : [];
    return match.length ? match : trees;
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
        const prefix = this.normalizePrefix(args.path_prefix);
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

  /**
   * Quita el prefijo "REPO:" de path/path_prefix/files[].path (así los muestran list_files y search_code
   * con varios repos) y devuelve ese repo para resolver el espacio de trabajo.
   */
  private splitRepoPaths(args: ToolArgs, workspaces: Workspace[]): string {
    if (!args || workspaces.length < 2) return '';
    let found = '';
    const strip = (value: unknown): unknown => {
      if (typeof value !== 'string') return value;
      const match = value.match(/^([A-Za-z0-9_.-]+):(\/.*)$/);
      if (match && workspaces.some((ws) => ws.name.toLowerCase() === match[1].toLowerCase())) {
        found = found || match[1];
        return match[2];
      }
      return value;
    };
    args.path = strip(args.path);
    args.path_prefix = strip(args.path_prefix);
    if (Array.isArray(args.files))
      args.files = args.files.map((file: unknown) =>
        file && typeof file === 'object' ? { ...file, path: strip((file as ToolFileArg).path) } : file,
      );
    return found;
  }

  private resolveWorkspace(workspaces: Workspace[], repo: unknown): Workspace | undefined {
    if (workspaces.length === 0) return undefined;
    const wanted = String(repo || '')
      .trim()
      .toLowerCase();
    return (wanted && workspaces.find((ws) => ws.name.toLowerCase() === wanted)) || workspaces[0];
  }

  // ---------------------------------------------------------------------------
  // Pre-filtro determinista (sin IA)
  // ---------------------------------------------------------------------------

  private async mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let index = 0;
    const worker = async () => {
      while (index < items.length) {
        const current = index++;
        results[current] = await fn(items[current]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
  }

  private normalizeText(value: string): string {
    return value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  private normalizePath(path: unknown): string {
    return (
      '/' +
      String(path || '')
        .trim()
        .replace(/^[^:/]+:(?=\/)/, '')
        .replace(/^\/+/, '')
    ).toLowerCase();
  }

  private normalizePrefix(prefix: unknown): string {
    const raw = String(prefix || '').trim();
    if (!raw || raw === '/') return '';
    return ('/' + raw.replace(/^\/+/, '')).toLowerCase();
  }

  private extractKeywords(text: string): string[] {
    const counts = new Map<string, number>();
    for (const word of this.normalizeText(text).split(/[^a-z0-9ñ]+/)) {
      if (word.length < 4 || STOPWORDS.has(word) || /^\d+$/.test(word)) continue;
      counts.set(word, (counts.get(word) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([word]) => word);
  }

  /** Ordena rutas por coincidencia con palabras clave (raíz de 5 letras) y tipo de archivo. */
  private rankFiles(files: string[], keywords: string[]): string[] {
    const stems = keywords.map((keyword) => keyword.slice(0, 5)).filter((stem) => stem.length >= 3);
    const scored = files.map((path, index) => {
      const normalized = this.normalizeText(path);
      let score = 0;
      for (const stem of stems) {
        if (normalized.includes(stem)) score += normalized.split('/').pop()!.includes(stem) ? 3 : 1;
      }
      if (SOURCE_HINTS.test(path)) score += 0.5;
      return { path, score, index };
    });
    return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.path);
  }

  private buildTreeSummary(rankedFiles: string[], truncated: boolean, compact: boolean): string {
    // Con el conjunto de cambios de la HU el árbol es secundario: se envía más corto para ahorrar tokens.
    const limit = compact ? 60 : CODE_AGENT_BUDGET.treeListingLimit;
    const shown = rankedFiles.slice(0, limit);
    const folders = new Map<string, number>();
    for (const path of rankedFiles) {
      const folder = path.split('/').slice(0, 4).join('/') || '/';
      folders.set(folder, (folders.get(folder) || 0) + 1);
    }
    const folderSummary = Array.from(folders.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, compact ? 15 : 40)
      .map(([folder, count]) => `${folder}/ (${count})`)
      .join('\n');

    return [
      `Carpetas principales (${rankedFiles.length} archivos${truncated ? ', árbol truncado' : ''}):`,
      folderSummary,
      '',
      `Archivos más relevantes (${shown.length}${rankedFiles.length > shown.length ? ` de ${rankedFiles.length}; usa list_files para ver más` : ''}):`,
      shown.join('\n'),
    ].join('\n');
  }

  private parseArgs(raw: string): ToolArgs {
    try {
      return JSON.parse(raw || '{}');
    } catch {
      return {};
    }
  }
}

/**
 * Corrige de forma determinista la etiqueta (CAMBIO HU) de los comportamientos
 * RT: si ninguna de sus citas archivo:línea cae en líneas cambiadas por la HU
 * (o el archivo no está en los cambios), pasa a (EXISTENTE). Solo degrada: un
 * RT mal marcado como cambio genera casos redundantes; uno existente no.
 */
export function reconcileChangeLabels(context: string, changedPaths: string[], diffs: Map<string, string>): string {
  const changedLinesCache = new Map<string, Set<number>>();
  const changedLines = (path: string): Set<number> | null => {
    const diff = diffs.get(path);
    if (!diff) return null;
    if (!changedLinesCache.has(path)) changedLinesCache.set(path, collectChangedLines(diff));
    return changedLinesCache.get(path)!;
  };
  // Admite nombres abreviados ("UseCase.java" → ".../ReceivableAndSpecialUseCase.java").
  const findChanged = (cited: string): string | undefined => {
    const name = cited.toLowerCase();
    return changedPaths.find((path) => (path.toLowerCase().split('/').pop() || '').endsWith(name));
  };

  return context
    .split('\n')
    .map((line) => {
      if (!/^\s*[-*]\s*\[RT-\d+\]\s*\(CAMBIO HU\)/.test(line)) return line;
      const source = line.match(/\bFuentes?:\s*(.*)$/i)?.[1] || '';
      const refs = [...source.matchAll(/([\w./…-]+\.[a-z]{2,10}):([\d,\s–-]+)/gi)];
      if (!refs.length) return line;

      let lastFile = '';
      const touchesChange = refs.some(([, file, ranges]) => {
        lastFile =
          file
            .replace(/^…|\.{3}/g, '')
            .split('/')
            .pop() || file;
        const path = findChanged(lastFile);
        if (!path) return false;
        const lines = changedLines(path);
        if (!lines) return true; // archivo cambiado sin diff visto: no se puede descartar
        return ranges.split(',').some((range) => {
          const [from, to = from] = range
            .trim()
            .split(/[–-]/)
            .map((n) => Number(n));
          if (!from) return false;
          for (let n = from; n <= (to || from); n++) if (lines.has(n)) return true;
          return false;
        });
      });
      return touchesChange ? line : line.replace('(CAMBIO HU)', '(EXISTENTE)');
    })
    .join('\n');
}

/** Números de línea agregados (±1), junto a eliminadas, y los de las eliminadas en el archivo base. */
function collectChangedLines(diff: string): Set<number> {
  const changed = new Set<number>();
  let pendingRemoval = false;
  let previous = 0;
  for (const raw of diff.split('\n')) {
    // Las citas de líneas eliminadas suelen usar la numeración del archivo base.
    const removed = raw.match(/^-\s*base\s+(\d+)\|/);
    if (removed) {
      changed.add(Number(removed[1]));
      pendingRemoval = true;
      continue;
    }
    const match = raw.match(/^([+ ])\s*(\d+)\|/);
    if (!match) continue;
    const lineNumber = Number(match[2]);
    if (match[1] === '+') [lineNumber - 1, lineNumber, lineNumber + 1].forEach((n) => changed.add(n));
    if (pendingRemoval) {
      [previous, lineNumber].forEach((n) => n && changed.add(n));
      pendingRemoval = false;
    }
    previous = lineNumber;
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Matriz criterios ↔ código (juez)
// ---------------------------------------------------------------------------

const RULE_LINE = /^\s*[-*]\s*\[(RT-\d+)\]\s*\((CAMBIO HU|EXISTENTE)\)\s*(.*)$/;

/** Secciones "## Título" del contexto, en orden. */
const EQUIVALENCE_LINE = /^(\s*[-*]\s*)(.+?)\s*=\s*(.+?)\s*Evidencias?:\s*(.*)$/i;
const CODE_TOKEN = /\b[A-Z][A-Z0-9_]+\b|\b\d+\b/g;

/**
 * Una equivalencia solo vale si su evidencia literal contiene el código y cada
 * número o código del significado (p. ej. "Modalidad 7 = DFFIS" exige un 7 junto
 * a DFFIS en la cita). Si no, el modelo la dedujo por posición o parecido y se
 * marca "no confirmada" para que la generación no la use.
 */
export function validateEquivalences(context: string): string {
  const sections = splitSections(context);
  const target = sections.find((item) => /equivalencias de códigos/i.test(item.title));
  if (!target?.body) return context;

  const body = target.body
    .split('\n')
    .flatMap(splitCompoundEquivalence)
    .map((line) => {
      const match = line.match(EQUIVALENCE_LINE);
      if (!match || /no confirmad/i.test(match[3])) return line;
      const evidence = (match[4].match(/`[^`]+`/g) || []).join(' ');
      // Del código se exige todo; del significado, números y códigos (no siglas cortas como "ME").
      const meaningTokens = (match[3].match(CODE_TOKEN) || []).filter((token) => /\d/.test(token) || token.length >= 4);
      const missing = [...new Set([...(match[2].match(CODE_TOKEN) || []), ...meaningTokens])].filter(
        (token) => !new RegExp(`(^|[^A-Za-z0-9_])${token}([^A-Za-z0-9_]|$)`).test(evidence),
      );
      if (evidence && !missing.length) return line;
      const reason = evidence ? `la evidencia citada no contiene ${missing.join(', ')}` : 'sin evidencia literal';
      return `${match[1]}${match[2].trim()} = no confirmada (${reason}).`;
    })
    .join('\n');

  return context.replace(target.body, body);
}

/**
 * "- Tipos: 1 = ABC, 2 = no confirmada. Evidencia: …" → una línea por par,
 * cada una con la misma evidencia, para validar cada equivalencia por separado.
 */
function splitCompoundEquivalence(line: string): string[] {
  const match = line.match(/^(\s*[-*]\s*)(?:([^:=]+):\s*)?(.+?)\s*(Evidencias?:.*)?$/i);
  if (!match || (match[3].match(/=/g) || []).length < 2) return [line];
  const label = (match[2] || '').trim().replace(/es$|s$/i, '');
  return match[3].split(/[,;]\s*(?=[^,;=]+=)/).map((pair) => {
    const [key, value] = pair.split('=').map((part) => part.trim().replace(/\.$/, ''));
    return `${match[1]}${label ? `${label} ` : ''}${key} = ${value}.${match[4] ? ` ${match[4]}` : ''}`;
  });
}

/** Solo las líneas con forma de receta ("- Dato: … | …"). */
export function recipeLines(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s*Dato:.*\|/i.test(line))
    .join('\n');
}

/** Reemplaza el cuerpo de una sección (o la agrega tras el flujo); sin cuerpo nuevo, no cambia nada. */
export function replaceSection(context: string, title: string, body: string): string {
  if (!body.trim()) return context;
  const sections = splitSections(context);
  const index = sections.findIndex((item) => item.title.toLowerCase() === title.toLowerCase());
  if (index >= 0) sections[index] = { title: sections[index].title, body };
  else
    sections.splice(Math.max(sections.findIndex((item) => /flujo de ejecución/i.test(item.title)) + 1, 0), 0, {
      title,
      body,
    });
  return sections.map((item) => (item.title ? `## ${item.title}\n${item.body}` : item.body)).join('\n\n');
}

export function splitSections(text: string): { title: string; body: string }[] {
  return text
    .split(/\n(?=##\s)/)
    .map((chunk) => {
      const match = chunk.match(/^##\s*([^\n]*)\n?([\s\S]*)$/);
      return match ? { title: match[1].trim(), body: match[2].trim() } : { title: '', body: chunk.trim() };
    })
    .filter((section) => section.title || section.body);
}

const section = (sections: { title: string; body: string }[], name: RegExp) =>
  sections.find((item) => name.test(item.title))?.body || '';

/** Lo que necesita el juez: flujo, reglas con código literal y búsquedas sin resultado. */
export function judgeFacts(agentContext: string): string {
  const sections = splitSections(agentContext);
  return sections
    .filter((item) =>
      /flujo de ejecución|equivalencias de códigos|reglas del código|búsquedas sin resultado/i.test(item.title),
    )
    .map((item) => `## ${item.title}\n${item.body}`)
    .join('\n\n');
}

/**
 * Matriz final: la cobertura del juez (con sus reglas resueltas a archivo:línea)
 * y, de forma determinista, los comportamientos (RT) que ningún criterio usa.
 */
export function buildCriteriaContext(agentContext: string, judgeOutput: string): string {
  const sections = splitSections(agentContext);
  const rules = new Map<string, { tag: string; text: string; source: string }>();
  section(sections, /reglas del código/i)
    .split('\n')
    .forEach((line) => {
      const match = line.match(RULE_LINE);
      if (!match) return;
      const source = match[3].match(/\bFuentes?:\s*(.*)$/i)?.[1]?.trim() || '';
      const text = match[3]
        .replace(/\s*\bFuentes?:.*$/i, '')
        .replace(/\s*C[oó]digo:\s*`[^`]*`\.?/i, '')
        .trim();
      rules.set(match[1], { tag: match[2], text, source });
    });

  const used = new Set<string>();
  const coverage = judgeOutput
    .split('\n')
    .filter((line) => /^\s*[-*]\s*\[CA-\d+\]/.test(line))
    .map((line) => {
      const refs = line.match(/\bReglas?:\s*([^\n]*)$/i)?.[1] || '';
      const ids = refs.match(/RT-\d+/g) || [];
      ids.forEach((id) => used.add(id));
      const sources = [...new Set(ids.map((id) => rules.get(id)?.source).filter(Boolean))];
      const base = line.replace(/\s*\bReglas?:\s*[^\n]*$/i, '').trim();
      return sources.length ? `${base} Fuente: ${sources.join('; ')}` : base;
    });

  if (!coverage.length) return agentContext;

  const uncovered = [...rules.entries()]
    .filter(([id]) => !used.has(id))
    .sort(([, a], [, b]) => (a.tag === b.tag ? 0 : a.tag === 'CAMBIO HU' ? -1 : 1))
    .map(([id, rule]) => `- [${id}] (${rule.tag}) ${rule.text}${rule.source ? ` Fuente: ${rule.source}` : ''}`);

  const keep = (name: RegExp, title: string) => {
    const body = section(sections, name);
    return body ? `## ${title}\n${body}` : '';
  };

  return [
    keep(/resumen técnico/i, 'Resumen técnico'),
    keep(/flujo de ejecución/i, 'Flujo de ejecución real'),
    keep(/receta de datos/i, 'Receta de datos'),
    keep(/equivalencias de códigos/i, 'Equivalencias de códigos'),
    `## Cobertura de criterios en el código\n${coverage.join('\n')}`,
    `## Comportamientos del código no cubiertos por los criterios\n${uncovered.length ? uncovered.join('\n') : 'Ninguno relevante'}`,
    keep(/datos de prueba/i, 'Datos de prueba sugeridos'),
    keep(/hallazgos para el diseño/i, 'Hallazgos para el diseño de pruebas'),
    keep(/archivos revisados/i, 'Archivos revisados'),
  ]
    .filter(Boolean)
    .join('\n\n');
}

const STATUS_SEVERITY = ['PARCIAL', 'DIFERENTE', 'SIN EVIDENCIA', 'IMPLEMENTADO'];
const CA_STATUS = /^(\s*[-*]\s*\[(CA-\d+)\][^\n]*?→\s*)(IMPLEMENTADO|PARCIAL|DIFERENTE|SIN EVIDENCIA)\b/;

/**
 * Combina varios veredictos del juez: el estado de cada CA es el de la mayoría
 * (empate → el más prudente: un ⚠ de más cuesta menos que un defecto sin
 * detectar) y el texto sale del veredicto que más coincide con la mayoría.
 */
/**
 * Vista compacta del historial para cada vuelta: los resultados de herramientas de vueltas
 * anteriores a las últimas KEEP_RECENT_TOOL_RESULTS se recortan (el modelo ya sacó sus conclusiones
 * de ahí y los archivos se pueden volver a pedir). No modifica `messages`: la exploración y los
 * archivos revisados no cambian; solo se reenvía menos texto viejo en cada llamada.
 */
export const KEEP_RECENT_TOOL_RESULTS = 6;
export const OLD_TOOL_RESULT_CHARS = 2500;
export function compactOldToolResults(messages: ChatMessage[]): ChatMessage[] {
  const toolIndexes = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
  const old = new Set(toolIndexes.slice(0, Math.max(0, toolIndexes.length - KEEP_RECENT_TOOL_RESULTS)));
  if (!old.size) return messages;
  return messages.map((m, i) => {
    const content = typeof m.content === 'string' ? m.content : '';
    if (!old.has(i) || content.length <= OLD_TOOL_RESULT_CHARS) return m;
    return {
      ...m,
      content: `${content.slice(0, OLD_TOOL_RESULT_CHARS)}\n…[resultado anterior recortado; vuelve a pedirlo si lo necesitas]`,
    };
  });
}

export function mergeJudgeVotes(outputs: string[]): string {
  const parsed = outputs
    .map((output) => {
      const lines = output.split('\n').filter((line) => CA_STATUS.test(line));
      return {
        lines,
        statuses: new Map(
          lines.map((line) => {
            const m = line.match(CA_STATUS)!;
            return [m[2], m[3]] as [string, string];
          }),
        ),
      };
    })
    .filter((vote) => vote.lines.length);
  if (!parsed.length) return outputs[0] || '';

  // Solo votan los veredictos con el número de criterios más frecuente.
  const counts = new Map<number, number>();
  parsed.forEach((vote) => counts.set(vote.lines.length, (counts.get(vote.lines.length) || 0) + 1));
  const modal = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const voters = parsed.filter((vote) => vote.lines.length === modal);

  const majority = new Map<string, string>();
  for (const id of voters[0].statuses.keys()) {
    const tally = new Map<string, number>();
    voters.forEach((vote) => {
      const status = vote.statuses.get(id);
      if (status) tally.set(status, (tally.get(status) || 0) + 1);
    });
    const best = [...tally.entries()].sort(
      (a, b) => b[1] - a[1] || STATUS_SEVERITY.indexOf(a[0]) - STATUS_SEVERITY.indexOf(b[0]),
    )[0];
    majority.set(id, best[0]);
  }

  const agreement = (vote: (typeof voters)[number]) =>
    [...majority].filter(([id, status]) => vote.statuses.get(id) === status).length;
  const base = voters.reduce((best, vote) => (agreement(vote) > agreement(best) ? vote : best));
  return [
    '## Cobertura de criterios en el código',
    ...base.lines.map((line) => {
      const id = line.match(CA_STATUS)![2];
      return line.replace(CA_STATUS, `$1${majority.get(id)}`);
    }),
  ].join('\n');
}

/** Proyecto y prefijos de los repos del aplicativo a partir de los repos analizados. */
function resolveAppScope(primaryRef: RepoRef, repoNames: string[]): AppScope | null {
  const prefixes = Array.from(
    new Set(
      repoNames.map((name) => name.match(/^([A-Za-z0-9]+)_/)?.[1]).filter((prefix): prefix is string => !!prefix),
    ),
  ).map((prefix) => `${prefix}_`);
  return primaryRef.project && prefixes.length ? { projectId: primaryRef.project, repoPrefixes: prefixes } : null;
}

/** Aviso para la IA cuando GitHub no dejó buscar algunos términos: no son "no encontrados". */
export function limitedNotice(limitedTerms: string[]): string {
  if (!limitedTerms.length) return '';
  return (
    `\nBÚSQUEDA NO DISPONIBLE para: ${limitedTerms.join(', ')} (GitHub limitó las búsquedas de código por minuto). ` +
    'NO concluyas que no existen ni los marques "no verificable en el repositorio": anótalos como "pendiente de verificar (búsqueda limitada)" ' +
    'o búscalos con otros términos más adelante.'
  );
}
