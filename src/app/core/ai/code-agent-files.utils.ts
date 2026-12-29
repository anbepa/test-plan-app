import type { AzureBranchDiff } from '@domain/models/code-agent.model';
import {
  CODE_AGENT_BUDGET,
  type AppScope,
  type RepoRef,
  type RepoTree,
  type ToolArgs,
  type ToolFileArg,
  type Workspace,
} from './code-agent-types';

/** Rutas, palabras clave y repositorios: el pre-filtro determinista del agente de código (sin IA). */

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
export const TEST_FILE =
  /(^|\/)(test|tests|__tests__|spec)(\/|$)|\.(spec|test)\.|Test\.(java|kt|cs)$|Tests?\.(cs|py)$/i;
export const BUILD_FILE =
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

/**
 * Textos entre comillas de los criterios (menús, botones, mensajes): se buscan tal cual en el aplicativo.
 * Van primero las frases, que ubican la pantalla mejor que una palabra suelta.
 */
export function quotedTexts(criteria: string, max: number): string[] {
  const found = [...criteria.matchAll(/["“«]([^"“”«»\n]{4,70})["”»]/g)].map(([, text]) => text.trim());
  const unique = [...new Map(found.map((text) => [text.toLowerCase(), text])).values()];
  const words = (text: string) => (/\s/.test(text) ? 0 : 1);
  return unique.sort((a, b) => words(a) - words(b)).slice(0, max);
}

/**
 * Índices de los archivos cuyo diff vale la pena descargar de entrada: los primeros de cada capa, en el orden
 * recibido (del más al menos afín). Una HU con merges trae cientos y solo caben unos pocos en el prompt.
 */
export function pickDiffCandidates(items: { layer: CodeLayer; skip: boolean }[], max: number): Set<number> {
  const usable = items.map((item, index) => ({ ...item, index })).filter((item) => !item.skip);
  const layers = Array.from(new Set(usable.map((item) => item.layer)));
  const share = Math.ceil(max / Math.max(layers.length, 1));
  const picked = layers.flatMap((layer) => usable.filter((item) => item.layer === layer).slice(0, share));
  const rest = usable.filter((item) => !picked.includes(item)).slice(0, Math.max(0, max - picked.length));
  return new Set([...picked, ...rest].map((item) => item.index));
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;
  const worker = async () => {
    while (index < items.length) {
      const current = index++;
      results[current] = await fn(items[current], current);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function normalizeText(value: string): string {
  return value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function normalizePath(path: unknown): string {
  return (
    '/' +
    String(path || '')
      .trim()
      .replace(/^[^:/]+:(?=\/)/, '')
      .replace(/^\/+/, '')
  ).toLowerCase();
}

export function normalizePrefix(prefix: unknown): string {
  const raw = String(prefix || '').trim();
  if (!raw || raw === '/') return '';
  return ('/' + raw.replace(/^\/+/, '')).toLowerCase();
}

export function extractKeywords(text: string): string[] {
  const counts = new Map<string, number>();
  for (const word of normalizeText(text).split(/[^a-z0-9ñ]+/)) {
    if (word.length < 4 || STOPWORDS.has(word) || /^\d+$/.test(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([word]) => word);
}

/** Ordena rutas por coincidencia con palabras clave (raíz de 5 letras) y tipo de archivo. */
export function rankFiles(files: string[], keywords: string[]): string[] {
  const stems = keywords.map((keyword) => keyword.slice(0, 5)).filter((stem) => stem.length >= 3);
  const scored = files.map((path, index) => {
    const normalized = normalizeText(path);
    let score = 0;
    for (const stem of stems) {
      if (normalized.includes(stem)) score += normalized.split('/').pop()!.includes(stem) ? 3 : 1;
    }
    if (SOURCE_HINTS.test(path)) score += 0.5;
    return { path, score, index };
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.path);
}

export function buildTreeSummary(rankedFiles: string[], truncated: boolean, compact: boolean): string {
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

export function buildBranchChangesSummary(
  diff: AzureBranchDiff | null,
  baseBranch: string,
  rankedChanged: string[],
): string {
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

export function treesFor(trees: RepoTree[], repo: unknown): RepoTree[] {
  const wanted = String(repo || '')
    .trim()
    .toLowerCase();
  const match = wanted ? trees.filter((tree) => tree.name.toLowerCase() === wanted) : [];
  return match.length ? match : trees;
}

/**
 * Quita el prefijo "REPO:" de path/path_prefix/files[].path (así los muestran list_files y search_code
 * con varios repos) y devuelve ese repo para resolver el espacio de trabajo.
 */
export function splitRepoPaths(args: ToolArgs, workspaces: Workspace[]): string {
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

/**
 * read_files con archivos de varios repos (el repo dentro de cada archivo, o "REPO:/ruta"): una lectura por
 * repo. Sin esto se leían todos del primero y la herramienta respondía que el archivo no existe.
 */
export function readsByRepo(args: ToolArgs): ToolArgs[] {
  const reads = new Map<string, ToolFileArg[]>();
  for (const file of Array.isArray(args.files) ? (args.files as (ToolFileArg | null)[]) : []) {
    if (!file) continue;
    const [, prefix = '', path = file.path] =
      /^([A-Za-z0-9_.-]{3,}):(\/[^:]*)(?::\d+(?:-\d+)?)?$/.exec(String(file.path ?? '')) ?? [];
    const repo = String(file.repo || prefix || args.repo || '').trim();
    reads.set(repo, [...(reads.get(repo) ?? []), { ...file, path }]);
  }
  if (!reads.size) return [args];
  return [...reads].map(([repo, files]) => ({ ...args, ...(repo ? { repo } : {}), files }));
}

export function resolveWorkspace(workspaces: Workspace[], repo: unknown): Workspace | undefined {
  if (workspaces.length === 0) return undefined;
  const wanted = String(repo || '')
    .trim()
    .toLowerCase();
  return (wanted && workspaces.find((ws) => ws.name.toLowerCase() === wanted)) || workspaces[0];
}

export function parseArgs(raw: string): ToolArgs {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

/** Proyecto y prefijos de los repos del aplicativo a partir de los repos analizados. */
export function resolveAppScope(primaryRef: RepoRef, repoNames: string[]): AppScope | null {
  const prefixes = Array.from(
    new Set(
      repoNames.map((name) => name.match(/^([A-Za-z0-9]+)_/)?.[1]).filter((prefix): prefix is string => !!prefix),
    ),
  ).map((prefix) => `${prefix}_`);
  return primaryRef.project && prefixes.length ? { projectId: primaryRef.project, repoPrefixes: prefixes } : null;
}
