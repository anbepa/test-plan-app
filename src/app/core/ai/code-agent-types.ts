import type { CodeEvidenceSource } from '../config/code-agent-prompts.config';
import type {
  AzureAppSearchResult,
  AzureBranchChange,
  AzureBranchDiff,
  AzureFileDiff,
  AzureRepoFile,
  AzureRepoFileRequest,
  AzureRepoSearchResult,
  AzureRepoTree,
  FileDiffSegments,
  WorkItemChangedFile,
  WorkItemChangeGroup,
  WorkItemChanges,
} from '@domain/models/code-agent.model';

/** Tipos y presupuesto del agente de exploración de código (sin dependencias de Angular). */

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
  /** GitHub Copilot: nivel de esfuerzo con el que respondió el modelo. */
  reasoning_effort?: string;
  /** GitHub Copilot en «Automático»: el modelo que eligió. */
  auto_model?: string;
}

/** El modelo que Copilot eligió al empezar una pregunta: los pasos siguientes usan el mismo. */
export interface AutoChoice {
  model?: string;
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
export interface AppScope {
  projectId: string;
  repoPrefixes: string[];
}

/** Argumentos de una herramienta tal como los envía el modelo (JSON sin validar). */
export interface ToolArgs {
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
export interface ToolFileArg {
  repo?: unknown;
  path?: unknown;
  start_line?: unknown;
  end_line?: unknown;
}

/** Error de herramienta o de HTTP (HttpErrorResponse, Error o el cuerpo del backend). */
export interface ToolErrorLike {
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
  /** Pasos en los que se le recuerda buscar los criterios que siguen sin código (un modelo liviano cierra pronto). */
  checkSteps: [4, 7],
  maxFilesRead: 24,
  maxToolOutputChars: 90_000,
  maxToolResultChars: 24_000,
  maxDurationMs: 240_000,
  treeListingLimit: 250,
  branchChangesListingLimit: 80,
  /** Diffs que se envían de entrada (sin gastar pasos del agente). */
  preloadDiffChars: 28_000,
  /** Cupo aparte para las pantallas de la HU: si no van de entrada, el agente las pide tarde y reescribe el contexto. */
  screenDiffChars: 12_000,
  maxScreens: 8,
  /** Archivos cuyo diff se descarga de entrada (los más afines de cada capa); los demás se piden con diff_file. */
  preloadCandidates: 60,
  /** Archivos cambiados sin precargar que se listan en el prompt (la lista viaja en cada paso). */
  maxListedChanges: 120,
  /** Diffs de archivos citados que faltan por ver al cerrar, para corregir (CAMBIO HU)/(EXISTENTE). */
  maxCitedDiffs: 20,
  diffConcurrency: 6,
  /** search_code: archivos por búsqueda (en lotes paralelos del tamaño que acepta el backend). */
  maxSearchFiles: 150,
  searchBatchSize: 30,
  maxSearchMatches: 80,
  /** Jueces en paralelo (criterios ↔ código): el estado de cada criterio se decide por mayoría. */
  // 2 votos (antes 3): la llamada va a temperatura 0, así que el tercer voto casi siempre repetía el veredicto.
  judgeVotes: 2,
  /** Criterios por llamada del juez: con más, la respuesta se cortaba y los últimos quedaban sin evaluar. */
  judgeCriteria: 10,
  /** Receta de datos: pasos del sub-agente que busca cómo se crea cada dato (corre junto al juez). */
  recipeSteps: 5,
  /** search_app del agente principal: lo que no aparece en 4 búsquedas rara vez aparece en la 9.ª (cada paso reenvía todo el historial). */
  maxAppSearches: 4,
  /** Textos de los criterios que se ubican en el aplicativo antes del primer paso, y coincidencias de cada uno. */
  quotedTexts: 8,
  quotedTextMatches: 3,
  /** Archivos de esos textos cuyo código va ya leído en el prompt (el más afín de cada texto). */
  quotedTextFiles: 6,
};

export interface Workspace {
  name: string;
  ref: RepoRef;
  files: WorkItemChangedFile[];
  group: WorkItemChangeGroup;
}

/** Árbol de archivos de un repo de la HU (rutas ordenadas por relevancia). */
export interface RepoTree {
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
  /** Lo que se dejó por fuera de los cambios de la HU y por qué. */
  changeNotes: string[];
}
