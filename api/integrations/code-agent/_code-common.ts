/** Reglas comunes del agente de código (Azure Repos y GitHub): límites, archivos legibles, secretos y validaciones. */

/** Directorios que nunca aportan contexto funcional. */
const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'bin',
  'obj',
  '.git',
  'target',
  'vendor',
  'coverage',
  '.angular',
  '.next',
  '.nuxt',
  'out',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  'pods',
  '.gradle',
  '.mvn',
  'bower_components',
  '.terraform',
  'tmp',
  'temp',
  'logs',
]);

/** Extensiones de texto/código que el agente puede leer. */
const ALLOWED_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'java',
  'kt',
  'kts',
  'cs',
  'vb',
  'py',
  'go',
  'rb',
  'php',
  'scala',
  'swift',
  'm',
  'dart',
  'rs',
  'vue',
  'svelte',
  'html',
  'htm',
  'cshtml',
  'razor',
  'css',
  'scss',
  'less',
  'sql',
  'json',
  'yaml',
  'yml',
  'xml',
  'gradle',
  'properties',
  'md',
  'feature',
  'groovy',
  'sh',
  'graphql',
  'gql',
  'proto',
  'jsp',
  'xhtml',
  'txt',
  // Plantillas de reportes/documentos (p. ej. JasperReports): son la lógica visible de los reportes.
  'jrxml',
  'xsl',
  'xslt',
  'ftl',
]);

/** Archivos que pueden contener secretos: nunca se envían a la IA. */
const SECRET_FILE_PATTERNS = [
  /(^|\/)\.env(\.|$)/i,
  /\.(pem|key|pfx|p12|crt|cer|jks|keystore)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)/i,
  /(^|\/)appsettings[^/]*\.json$/i,
  /(^|\/)web\.config$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)[^/]*secret[^/]*$/i,
  /(^|\/)[^/]*credential[^/]*$/i,
  /(^|\/)local\.settings\.json$/i,
];

/** Archivos ruidosos (generados) que no aportan contexto. */
const NOISE_FILE_PATTERNS = [
  /(^|\/)(package-lock|yarn\.lock|pnpm-lock|composer\.lock|gemfile\.lock|poetry\.lock)/i,
  /\.min\.(js|css)$/i,
  /\.map$/i,
  /\.d\.ts$/i,
  /\.(spec|test)\.snap$/i,
];

/** Enmascara valores sensibles dentro del contenido antes de enviarlo a la IA. */
const SECRET_VALUE_PATTERNS = [
  /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|connectionstring|connection_string)\s*["']?\s*[:=]\s*["']?)([^"'\s;,}]{4,})/gi,
  /(AccountKey=)([^;"'\s]+)/gi,
  /(Bearer\s+)([A-Za-z0-9\-._~+/]{20,}=*)/g,
  /(eyJ[A-Za-z0-9_-]{10,}\.)([A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
];

const LIMITS = {
  maxTreeItems: 4000,
  maxFilesPerRead: 6,
  maxCharsPerFile: 14000,
  maxSearchFiles: 30,
  maxSearchMatches: 60,
  searchConcurrency: 6,
  maxBranchChanges: 1000,
  maxAppSearchFiles: 12,
  maxAppSearchMatches: 30,
  maxDiffCells: 4000000,
  diffContextLines: 3,
};

class CodeAgentError extends Error {
  readonly status: number;
  /** Límite de consultas de GitHub: cuándo se libera (ms), si se sabe. */
  declare resetAt?: number | null;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'CodeAgentError';
    this.status = status;
  }
}

/** Cuándo se libera un límite de consultas, para el mensaje de la pantalla. */
function releaseText(resetAt: number | null): string {
  if (!resetAt) return 'en unos minutos';
  const time = new Date(resetAt).toLocaleTimeString('es-CO', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Bogota',
  });
  return `hacia las ${time} (hora de Colombia)`;
}

// ---------------------------------------------------------------------------
// Tipos comunes
// ---------------------------------------------------------------------------

/** Lo que se lee de un error capturado (puede no ser un `Error`). */
export type ErrorLike = { message?: string } | null | undefined;

export type VersionType = 'branch' | 'commit';

/** Versión a leer: rama o commit exacto. */
export interface RepoVersion {
  version: string;
  versionType: VersionType;
}

/**
 * Acceso mínimo al repositorio que necesitan las funciones genéricas (diffs,
 * búsqueda, agrupación de cambios). Azure y GitHub implementan el mismo contrato.
 */
export interface RepoSource {
  /** Texto del archivo en esa versión. */
  content(
    project: string,
    repositoryId: string,
    version: string,
    path: string,
    versionType?: VersionType,
  ): Promise<string>;
  /** Rutas legibles del árbol en ese commit. */
  treeFiles(project: string, repositoryId: string, commit: string): Promise<string[]>;
}

/** Parámetros de la URL, sin validar: cada ruta valida los que usa. */
export interface RouteQuery {
  project?: unknown;
  repositoryId?: unknown;
  workItemId?: unknown;
  search?: unknown;
  branch?: unknown;
  top?: unknown;
}

/** Commit de un repo, igual para Azure Repos y GitHub. */
export interface CommitSummary {
  id: string;
  author: string;
  date: string;
  /** Primera línea del mensaje. */
  message: string;
}

/** Cuántos commits se listan: 20, hasta 50. */
function commitCount(top: unknown): number {
  return Math.min(Math.max(Math.trunc(Number(top)) || 20, 1), 50);
}

/** Cuerpo de la petición, sin validar: cada ruta valida los campos que usa. */
export interface RouteBody {
  project?: unknown;
  projectId?: unknown;
  repositoryId?: unknown;
  branch?: unknown;
  commit?: unknown;
  scopePath?: unknown;
  files?: unknown;
  terms?: unknown;
  paths?: unknown;
  baseBranch?: unknown;
  path?: unknown;
  changeType?: unknown;
  originalPath?: unknown;
  baseCommit?: unknown;
  targetCommit?: unknown;
  segments?: unknown;
  exclude?: unknown;
  repoPrefixes?: unknown;
  prefixes?: unknown;
  repo?: unknown;
  owner?: unknown;
  repoFilter?: unknown;
  token?: unknown;
  enabled?: unknown;
}

// ---------------------------------------------------------------------------
// Utilidades de rutas y filtros
// ---------------------------------------------------------------------------

function requireString(value: unknown, fieldName: string): string {
  const str = typeof value === 'string' ? value.trim() : '';
  if (!str) throw new CodeAgentError(400, `El campo "${fieldName}" es obligatorio.`);
  return str;
}

function normalizeRepoPath(path: unknown): string {
  const raw = String(path || '')
    .trim()
    .replace(/\\/g, '/');
  if (!raw || raw === '/') return '/';
  if (raw.split('/').some((segment) => segment === '..')) {
    throw new CodeAgentError(400, 'Ruta inválida.');
  }
  return '/' + raw.replace(/^\/+/, '').replace(/\/+$/, '');
}

function normalizeBranch(branch: unknown): string {
  return requireString(branch, 'branch').replace(/^refs\/heads\//i, '');
}

function getExtension(path: string): string {
  const fileName = path.split('/').pop() || '';
  const dotIndex = fileName.lastIndexOf('.');
  return dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : '';
}

function isSecretFile(path: string): boolean {
  return SECRET_FILE_PATTERNS.some((pattern) => pattern.test(path));
}

function isReadableFile(path: string): boolean {
  const segments = path.toLowerCase().split('/').filter(Boolean);
  if (segments.slice(0, -1).some((segment) => EXCLUDED_DIRS.has(segment))) return false;
  if (isSecretFile(path)) return false;
  if (NOISE_FILE_PATTERNS.some((pattern) => pattern.test(path))) return false;
  return ALLOWED_EXTENSIONS.has(getExtension(path));
}

function redactSecrets(content: string): string {
  let result = content;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, (_match: string, prefix: string) => `${prefix}***REDACTED***`);
  }
  return result;
}

/**
 * Versión a leer: commit exacto (si viene "commit") o rama. Leer por commit
 * permite analizar justo el código que entró con los PRs de la HU.
 */
function resolveVersion(body: { commit?: unknown; branch?: unknown }): RepoVersion {
  const commit = typeof body.commit === 'string' ? body.commit.trim() : '';
  if (commit) return { version: requireCommit(commit, 'commit'), versionType: 'commit' };
  return { version: normalizeBranch(body.branch), versionType: 'branch' };
}

function requireCommit(value: unknown, fieldName: string): string {
  const commit = requireString(value, fieldName);
  if (!/^[0-9a-f]{40}$/i.test(commit)) throw new CodeAgentError(400, `El campo "${fieldName}" no es un commit válido.`);
  return commit;
}

function stripHeads(refName: unknown): string {
  return String(refName || '').replace(/^refs\/heads\//, '');
}

/** `Boolean` como filtro, que además quita `null`/`undefined` del tipo. */
const truthy = <T>(value: T): value is NonNullable<T> => Boolean(value);

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++;
      results[current] = await fn(items[current]);
    }
  });
  await Promise.all(workers);
  return results;
}

export {
  CodeAgentError,
  commitCount,
  isReadableFile,
  LIMITS,
  mapLimit,
  normalizeBranch,
  normalizeRepoPath,
  redactSecrets,
  releaseText,
  requireCommit,
  requireString,
  resolveVersion,
  stripHeads,
  truthy,
};
