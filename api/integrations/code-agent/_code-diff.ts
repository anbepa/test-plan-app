/** Diferencias por líneas entre dos versiones de un archivo. */
import {
  CodeAgentError,
  isReadableFile,
  LIMITS,
  normalizeRepoPath,
  redactSecrets,
  requireCommit,
  type RepoSource,
} from './_code-common';

/** Línea del diff (números 1-based): sin cambio, eliminada o agregada. */
export interface DiffOp {
  type: ' ' | '-' | '+';
  baseLine?: number;
  targetLine?: number;
  text: string;
}

/** Un PR/commit de la HU sobre un archivo: de baseCommit a targetCommit. */
export interface DiffSegment {
  label: string;
  baseCommit: string;
  targetCommit: string;
  changeType: string;
  originalPath: string;
}

/** Tramos seguidos (sin cambios ajenos entre ellos) con el texto inicial y final. */
export interface FileChain {
  base: string;
  target: string;
  labels: string[];
}

/** Líneas agregadas/eliminadas (lineKey). */
export interface ChangedLines {
  added: Set<string>;
  removed: Set<string>;
}

/** Tramo tal como llega del cliente (sin validar). */
interface SegmentInput {
  label?: unknown;
  baseCommit?: unknown;
  targetCommit?: unknown;
  changeType?: unknown;
  originalPath?: unknown;
}

/** Campos del cuerpo de file-diff (sin validar). */
export interface FileDiffBody {
  path?: unknown;
  changeType?: unknown;
  originalPath?: unknown;
  segments?: unknown;
  exclude?: unknown;
  baseCommit?: unknown;
  targetCommit?: unknown;
}

/** Clave de comparación: ignora indentación y espacios repetidos (re-formateos no son cambios funcionales). */
function lineKey(line: string): string {
  return line.trim().replace(/\s+/g, ' ');
}

/**
 * Diff por líneas (LCS) entre dos textos, ignorando diferencias de espacios.
 * Recorta prefijo/sufijo comunes y devuelve null si el bloque central es
 * demasiado grande para calcularlo.
 */
function computeLineDiff(baseText: string[], targetText: string[]): DiffOp[] | null {
  const baseLines = baseText;
  const targetLines = targetText;
  const baseKeys = baseLines.map(lineKey);
  const targetKeys = targetLines.map(lineKey);
  let start = 0;
  while (start < baseKeys.length && start < targetKeys.length && baseKeys[start] === targetKeys[start]) start++;
  let endBase = baseLines.length;
  let endTarget = targetLines.length;
  while (endBase > start && endTarget > start && baseKeys[endBase - 1] === targetKeys[endTarget - 1]) {
    endBase--;
    endTarget--;
  }

  const a = baseKeys.slice(start, endBase);
  const b = targetKeys.slice(start, endTarget);
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > LIMITS.maxDiffCells) return null;

  // lcs[i][j] = LCS de a[i..] y b[j..]
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }

  // ops: { type: ' ' | '-' | '+', baseLine, targetLine, text } (líneas 1-based)
  const ops: DiffOp[] = [];
  for (let k = 0; k < start; k++) ops.push({ type: ' ', baseLine: k + 1, targetLine: k + 1, text: targetLines[k] });
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ type: ' ', baseLine: start + i + 1, targetLine: start + j + 1, text: targetLines[start + j] });
      i++;
      j++;
    } else if (i < n && (j >= m || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      ops.push({ type: '-', baseLine: start + i + 1, text: baseLines[start + i] });
      i++;
    } else {
      ops.push({ type: '+', targetLine: start + j + 1, text: targetLines[start + j] });
      j++;
    }
  }
  for (let k = 0; k < baseLines.length - endBase; k++) {
    ops.push({ type: ' ', baseLine: endBase + k + 1, targetLine: endTarget + k + 1, text: targetLines[endTarget + k] });
  }
  return ops;
}

/**
 * Formatea el diff en bloques (hunks) con contexto, numerados con la línea de la rama.
 * Con `known` ({ added, removed } de lineKey) solo se muestran los hunks con líneas que no estén ya en esos cambios.
 */
function formatHunks(ops: DiffOp[], known: ChangedLines | null = null): string {
  const context = LIMITS.diffContextLines;
  const novel = (op: DiffOp) =>
    op.type !== ' ' && (!known || !known[op.type === '+' ? 'added' : 'removed'].has(lineKey(op.text)));
  const changed = ops.map(novel);
  const keep: boolean[] = new Array(ops.length).fill(false);
  changed.forEach((isChanged, index) => {
    if (!isChanged) return;
    for (let k = Math.max(0, index - context); k <= Math.min(ops.length - 1, index + context); k++) keep[k] = true;
  });

  let output = '';
  let inHunk = false;
  for (let index = 0; index < ops.length; index++) {
    if (!keep[index]) {
      inHunk = false;
      continue;
    }
    let op = ops[index];
    if (op.type !== ' ' && !changed[index]) {
      if (op.type === '-') continue;
      op = { ...op, type: ' ' };
    }
    if (!inHunk) {
      output += `@@ cerca de la línea ${op.targetLine || op.baseLine} @@\n`;
      inHunk = true;
    }
    const lineNumber = op.type === '-' ? `base ${op.baseLine}` : String(op.targetLine);
    output += `${op.type} ${lineNumber}| ${lineKey(op.text)}\n`;
    if (output.length > LIMITS.maxCharsPerFile) {
      output += '…[diff truncado: usa read_files con rango de líneas para ver más]\n';
      break;
    }
  }
  return output || 'Sin cambios de contenido (posible cambio de permisos, renombre o fin de línea).';
}

const MAX_DIFF_SEGMENTS = 20;
const splitLines = (text: string) => (text ? text.split(/\r?\n/) : []);

/** Valida los tramos (PR/commit de la HU) que llegan del cliente. */
function normalizeSegments(list: unknown, path: string): DiffSegment[] | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  if (list.length > MAX_DIFF_SEGMENTS) throw new CodeAgentError(400, 'Demasiados tramos para el diff.');
  return list.map((segment: SegmentInput | null | undefined, index: number) => ({
    label: String((segment && segment.label) || '').slice(0, 120),
    baseCommit: requireCommit(segment && segment.baseCommit, `segments[${index}].baseCommit`),
    targetCommit: requireCommit(segment && segment.targetCommit, `segments[${index}].targetCommit`),
    changeType: String((segment && segment.changeType) || 'edit').toLowerCase(),
    originalPath: segment && segment.originalPath ? normalizeRepoPath(segment.originalPath) : path,
  }));
}

/**
 * Cambios de la HU sobre un archivo como tramos base→target. Dos PRs/commits seguidos de la HU se unen en un
 * tramo solo si nadie más tocó el archivo entre ellos (el target del primero es igual a la base del segundo);
 * si no, quedan separados y los cambios intermedios de otras HUs no se atribuyen a esta.
 */
async function fileChains(
  source: RepoSource,
  project: string,
  repositoryId: string,
  path: string,
  segments: DiffSegment[],
): Promise<FileChain[]> {
  const cache = new Map<string, Promise<string>>();
  const content = (filePath: string, commit: string | null): Promise<string> => {
    if (!commit) return Promise.resolve('');
    const key = `${commit}|${filePath}`;
    if (!cache.has(key)) {
      cache.set(
        key,
        source
          .content(project, repositoryId, commit, filePath, 'commit')
          .then(redactSecrets)
          .catch(missingAsEmpty),
      );
    }
    return cache.get(key)!;
  };
  const texts = await Promise.all(
    segments.map((segment) =>
      Promise.all([
        content(segment.originalPath || path, segment.changeType.includes('add') ? null : segment.baseCommit),
        content(path, segment.changeType.includes('delete') ? null : segment.targetCommit),
      ]),
    ),
  );
  const chains: FileChain[] = [];
  segments.forEach((segment, index) => {
    const [base, target] = texts[index];
    const last = chains[chains.length - 1];
    if (last && last.target === base) {
      last.target = target;
      last.labels.push(segment.label);
    } else {
      chains.push({ base, target, labels: [segment.label] });
    }
  });
  return chains;
}

/** Líneas agregadas/eliminadas (lineKey) de los tramos; null si alguno es demasiado grande para compararlo. */
function chainsChangedLines(chains: FileChain[]): ChangedLines | null {
  const added = new Set<string>();
  const removed = new Set<string>();
  for (const chain of chains) {
    const ops = computeLineDiff(splitLines(chain.base), splitLines(chain.target));
    if (!ops) return null;
    for (const op of ops) {
      const key = lineKey(op.text);
      if (op.type !== ' ' && key) (op.type === '+' ? added : removed).add(key);
    }
  }
  return { added, removed };
}

/** Solo «no existe en ese commit» es un archivo vacío: con otro fallo, el diff mostraría cambios que no son. */
function missingAsEmpty(error: unknown): string {
  if (error instanceof CodeAgentError && error.status === 404) return '';
  throw error;
}

/**
 * Diff de un archivo. Con `segments` (un tramo por PR/commit de la HU) se muestran solo los cambios propios;
 * con `exclude` (tramos del mismo archivo en otra rama destino) solo lo que no esté ya en esa rama.
 * Sin ellos: diff entre baseCommit y targetCommit.
 */
async function getFileDiff(source: RepoSource, project: string, repositoryId: string, body: FileDiffBody) {
  const path = normalizeRepoPath(body.path);
  if (!isReadableFile(path)) {
    return { path, error: 'Archivo no permitido (binario, generado o potencialmente con secretos).' };
  }
  const changeType = String(body.changeType || 'edit').toLowerCase();
  const originalPath = body.originalPath ? normalizeRepoPath(body.originalPath) : path;
  const segments = normalizeSegments(body.segments, path) || [
    {
      label: '',
      baseCommit: requireCommit(body.baseCommit, 'baseCommit'),
      targetCommit: requireCommit(body.targetCommit, 'targetCommit'),
      changeType,
      originalPath,
    },
  ];
  const exclude = normalizeSegments(body.exclude, path);

  const [chains, excluded] = await Promise.all([
    fileChains(source, project, repositoryId, path, segments),
    exclude ? fileChains(source, project, repositoryId, path, exclude) : Promise.resolve(null),
  ]);
  const known = excluded ? chainsChangedLines(excluded) : null;

  let added = 0;
  let removed = 0;
  const parts: string[] = [];
  for (const chain of chains) {
    const ops = computeLineDiff(splitLines(chain.base), splitLines(chain.target));
    if (!ops) {
      return {
        path,
        changeType,
        error: 'El archivo cambió demasiado para calcular el diff; léelo con read_files (por rangos).',
      };
    }
    added += ops.filter((op) => op.type === '+').length;
    removed += ops.filter((op) => op.type === '-').length;
    const hunks = formatHunks(ops, known);
    parts.push(chains.length > 1 ? `[${chain.labels.filter(Boolean).join(', ')}]\n${hunks}` : hunks);
  }
  let diff = parts.join('\n');
  if (chains.length > 1) {
    diff =
      '(Entre los cambios de la HU otras HUs modificaron este archivo: se muestra cada cambio propio por separado y no lo de otras HUs.)\n' +
      diff;
  }
  if (known) diff = '(Solo los cambios que no están ya en la otra rama destino de la HU.)\n' + diff;
  const previous = segments.find((segment) => segment.originalPath && segment.originalPath !== path);
  if (previous) {
    diff =
      `(Script nuevo que redefine un objeto existente: se compara con su definición anterior ${previous.originalPath}.)\n` +
      diff;
  }
  return { path, changeType, added, removed, diff };
}

export { chainsChangedLines, fileChains, getFileDiff };
