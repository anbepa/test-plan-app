/**
 * Modelos del Agente de exploración de código (Azure Repos).
 */

/**
 * Fuente de contexto para generar escenarios:
 *  - criteria:      solo HU + criterios (comportamiento original).
 *  - criteria-code: HU + criterios como fuente principal; el código complementa.
 *  - code:          el código es la fuente principal (criterios opcionales).
 */
export type ContextSource = 'criteria' | 'criteria-code' | 'code';

/** Dónde vive el código de la HU: Azure Repos o GitHub. */
export type CodeProvider = 'azure' | 'github';

/** Conexión de GitHub (origen del código), sin el token. */
export interface GithubCodeConnection {
  id: string;
  owner: string;
  repoFilter: string;
  enabled: boolean;
  status: 'connected' | 'invalid' | 'expired' | 'disconnected';
  tokenHint: string;
  lastValidatedAt: string | null;
  updatedAt?: string | null;
  /** Solo al guardar: resultado de la validación. */
  login?: string;
  repositories?: number;
  sample?: string[];
}

/** Estado del índice de código del aplicativo y repos que faltan o cambiaron. */
export interface CodeIndexPlan {
  repos: number;
  indexedRepos: number;
  files: number;
  lastIndexedAt: string | null;
  pending: { repo: string; reason: string }[];
}

export interface CodeIndexRefreshResult {
  results: { repo: string; branch: string; sha?: string; files?: number; ms?: number; skipped?: string }[];
}

export interface GithubCodeConnectionPayload {
  owner: string;
  repoFilter?: string;
  token?: string;
  enabled?: boolean;
}

export interface AzureRepoProject {
  id: string;
  name: string;
}

export interface AzureRepository {
  id: string;
  name: string;
  defaultBranch: string;
  projectId?: string;
}

export interface AzureRepoBranch {
  name: string;
  commitId: string;
}

/** Commit de un repo: quién, cuándo y la primera línea del mensaje. */
export interface RepoCommit {
  id: string;
  author: string;
  date: string;
  message: string;
}

export interface AzureLinkedBranch {
  projectId: string;
  repositoryId: string;
  branch: string;
}

export interface AzureRepoTree {
  scopePath: string;
  totalFiles: number;
  readableFiles: number;
  truncated: boolean;
  files: string[];
}

export interface AzureRepoFileRequest {
  path: string;
  startLine?: number;
  endLine?: number;
}

export interface AzureRepoFile {
  path: string;
  totalLines?: number;
  startLine?: number;
  endLine?: number;
  truncated?: boolean;
  content?: string;
  error?: string;
}

export interface AzureBranchChange {
  path: string;
  changeType: string;
  originalPath?: string;
}

/** Cambios de la rama de la HU vs su rama base (desde el ancestro común). */
export interface AzureBranchDiff {
  baseBranch: string;
  branch: string;
  commonCommit: string | null;
  targetCommit: string | null;
  aheadCount: number;
  behindCount: number;
  totalChangedFiles: number;
  allChangesIncluded: boolean;
  changes: AzureBranchChange[];
}

export interface AzureFileDiff {
  path: string;
  changeType?: string;
  added?: number;
  removed?: number;
  diff?: string;
  error?: string;
}

/** Cambio de un PR/commit de la HU sobre un archivo (contra su propio padre). */
export interface WorkItemFileSegment {
  label: string;
  baseCommit: string;
  targetCommit: string;
  changeType: string;
  originalPath?: string;
}

/** Archivo del conjunto de cambios de la HU, con su base y destino para el diff. */
export interface WorkItemChangedFile {
  path: string;
  changeType: string;
  baseCommit: string;
  targetCommit: string;
  /** Un tramo por PR/commit de la HU: el diff se arma con ellos para no incluir cambios de otras HUs. */
  segments?: WorkItemFileSegment[];
  /** Tramos del mismo archivo en la rama destino preferida: el diff muestra solo lo adicional. */
  exclude?: WorkItemFileSegment[];
  /** Script SQL nuevo que redefine un objeto: archivo con la definición anterior contra la que se compara. */
  previousDefinition?: string;
}

/** Tramos opcionales para el diff de un archivo de la HU. */
export type FileDiffSegments = Pick<WorkItemChangedFile, 'segments' | 'exclude'>;

/** Cambios de la HU en un repositorio + rama destino (PRs/commits vinculados o rama sin PR). */
export interface WorkItemChangeGroup {
  /** pr: PRs de la HU · commits: commits vinculados · branch: commits de una rama de la HU sin PR. */
  kind?: 'pr' | 'commits' | 'branch';
  projectId: string;
  repositoryId: string;
  repositoryName: string;
  targetBranch: string;
  sourceBranches: string[];
  prs: { id: number; title: string; status: string; sourceBranch: string; targetBranch: string }[];
  commits: { sha: string; comment?: string }[];
  lastDate: string | null;
  lastCommit: string;
  files: WorkItemChangedFile[];
  alsoMergedInto: string[];
  /** El grupo es otra rama destino del mismo trabajo y solo trae lo adicional a esta rama. */
  extraOver?: string;
  /** Rama principal del repo y si lo último de este grupo ya está en ella (falta si no se pudo comprobar). */
  defaultBranch?: { name: string; included: boolean };
}

export interface WorkItemChanges {
  /** GitHub limitó consultas durante la búsqueda: el resultado puede estar incompleto (hasta esa hora). */
  limitedUntil?: string;
  workItemId: number;
  groups: WorkItemChangeGroup[];
  /** PRs vinculados que no se analizan (promociones entre ramas o de otra HU). */
  omitted?: { repositoryName: string; prId: number; title: string; reason: string }[];
  /** Ramas de la HU que no aportan código (vacías, eliminadas o reutilizadas por otra HU). */
  emptyBranches?: { repositoryName: string; branch: string; reason: string }[];
}

/** Clave estable de un grupo de cambios (para incluirlo o excluirlo del análisis). */
export function changeGroupKey(group: Pick<WorkItemChangeGroup, 'repositoryId' | 'targetBranch'>): string {
  return `${group.repositoryId}|${group.targetBranch}`;
}

/** Coincidencias de la búsqueda en todos los repos del aplicativo (Azure Code Search). */
export interface AzureAppSearchResult {
  totalCount: number;
  matches: { repositoryName: string; branch?: string; path: string; line: number; text: string }[];
  /** Líneas encontradas en cada repo (contando las que no se muestran). */
  byRepo?: { repositoryName: string; lines: number }[];
  /** Hay más líneas que las contadas en totalCount. */
  capped?: boolean;
  /** Términos que no se pudieron buscar (límite de búsquedas de GitHub): no significa que no existan. */
  limitedTerms?: string[];
}

export interface AzureRepoSearchResult {
  searchedFiles: number;
  matches: { path: string; line: number; text: string }[];
}

/** Objetivo de exploración seleccionado en el formulario. */
export interface CodeExplorationTarget {
  project: string;
  repositoryId: string;
  repositoryName: string;
  branch: string;
  commitId: string;
  scopePath: string;
  /** Rama contra la que se compara (develop/main). Vacío = explorar sin diff. */
  baseBranch: string;
}

/** Rama que el usuario agrega a mano para analizarla junto con los cambios de la HU. */
export interface ExtraCodeTarget {
  project: string;
  repositoryId: string;
  repositoryName: string;
  branch: string;
  /** Rama principal del repositorio: se toman los cambios de `branch` desde que salió de ella. */
  baseBranch: string;
}

export interface CodeExplorationInput {
  /** Rama elegida en el formulario. Puede ser null si la HU tiene PRs/commits vinculados. */
  target: CodeExplorationTarget | null;
  /** ID de la HU en Azure Boards: permite usar sus PRs/commits vinculados. */
  workItemId?: number;
  /** PRs, commits y ramas de la HU que la pantalla acaba de consultar: el agente no los vuelve a pedir. */
  workItemChanges?: WorkItemChanges;
  /** Grupos de cambios de la HU que el usuario excluyó del análisis (changeGroupKey). */
  excludedGroups?: string[];
  /** Ramas agregadas a mano: se suman a los cambios de la HU (o los reemplazan si la HU no tiene). */
  extraTargets?: ExtraCodeTarget[];
  /** El usuario eligió ramas a mano en lugar de los cambios vinculados a la HU: estos no se analizan. */
  ignoreWorkItemGroups?: boolean;
  mode: ContextSource;
  description: string;
  acceptanceCriteria: string;
  /** Lista CA-xx que aún se está armando: mientras tanto se descarga el código de la HU. */
  numberedCriteria?: Promise<string>;
  userRequest: string;
  /** Fuerza un proveedor de IA (p. ej. siempre Copilot). */
  providerId?: string;
}

export type CodeAgentEventType = 'progress' | 'tool' | 'done';

/** Estado de cada criterio frente al código, según el agente. */
export type CriterionCodeStatus = 'IMPLEMENTADO' | 'PARCIAL' | 'DIFERENTE' | 'SIN EVIDENCIA';

export interface CodeAgentEvent {
  type: CodeAgentEventType;
  message: string;
  /** Solo en done: contexto técnico final en texto. */
  context?: string;
  filesReviewed?: string[];
}
