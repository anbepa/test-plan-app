import { BUILD_FILE, TEST_FILE, extractKeywords, rankFiles } from './code-agent-files.utils';
import type { Workspace } from './code-agent-types';

/** Qué parte de los cambios de la HU se quiere ver. */
export interface ChangesFilter {
  repo?: string;
  /** Texto que debe tener la ruta del archivo. */
  contains?: string;
  /** Archivos por repositorio como máximo. */
  maxFiles?: number;
}

const DEFAULT_FILES = 40;

/**
 * Resumen para el modelo de lo que cambió una HU: repositorios, PRs o ramas y archivos, sin diffs
 * (los pide después con diff_file, solo de los archivos que le sirven).
 */
export function describeChanges(
  workItemId: number | undefined,
  workspaces: readonly Workspace[],
  notes: readonly string[] = [],
  filter: ChangesFilter = {},
): string {
  const wantedRepo = filter.repo?.trim().toLowerCase();
  const groups = workspaces.filter((ws) => !wantedRepo || ws.name.toLowerCase().includes(wantedRepo));
  if (!groups.length) {
    const repos = Array.from(new Set(workspaces.map((ws) => ws.name)));
    return `La HU no cambió ese repositorio. Repositorios que sí cambió: ${repos.join(', ') || 'ninguno'}.`;
  }
  const prs = new Set(groups.flatMap((ws) => ws.group.prs.map((pr) => `${ws.name}#${pr.id}`)));
  const files = groups.reduce((sum, ws) => sum + ws.files.length, 0);
  return [
    `CAMBIOS DE CÓDIGO DE LA HU ${workItemId ?? ''}: ${prs.size} PR(s) y ${files} archivo(s) en ${groups.length} grupo(s) de repositorio y rama.`,
    ...groups.map((ws) => describeGroup(ws, filter)),
    notes.length ? `NO INCLUIDO:\n${notes.map((note) => `- ${note}`).join('\n')}` : '',
    'Para ver qué cambió en un archivo usa diff_file con su repo y ruta. read_files y search_code leen estos repos en la versión de la HU.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function mainBranchLine(main: Workspace['group']['defaultBranch']): string {
  if (!main) return 'Rama principal: no se pudo comprobar si ya tiene estos cambios.';
  return main.included
    ? `Rama principal («${main.name}»): SÍ tiene estos cambios.`
    : `Rama principal («${main.name}»): NO tiene el último commit de estos cambios.`;
}

function describeGroup(ws: Workspace, filter: ChangesFilter): string {
  const { group } = ws;
  const contains = filter.contains?.trim().toLowerCase();
  const max = filter.maxFiles ?? DEFAULT_FILES;
  const matching = ws.files.filter((file) => !contains || file.path.toLowerCase().includes(contains));
  const typeOf = new Map(matching.map((file) => [file.path, file.changeType]));
  const priority = (path: string) => (BUILD_FILE.test(path) ? 2 : TEST_FILE.test(path) ? 1 : 0);
  const keywords = extractKeywords(group.prs.map((pr) => pr.title).join('\n'));
  // El código primero, luego las pruebas y al final la configuración; en cada grupo, lo más afín a los PRs.
  const ordered = rankFiles(Array.from(typeOf.keys()), keywords).sort((a, b) => priority(a) - priority(b));
  const origin = [
    ...group.prs.map((pr) => `- PR ${pr.id} «${pr.title}» (${pr.status}): ${pr.sourceBranch} → ${pr.targetBranch}`),
    ...(group.prs.length
      ? []
      : group.commits.slice(0, 10).map((c) => `- Commit ${c.sha.slice(0, 8)} «${(c.comment || '').split('\n')[0]}»`)),
  ];
  const state = group.prs.length
    ? ''
    : group.kind === 'branch'
      ? ' · rama SIN PR (no integrada)'
      : ' · commits vinculados, sin PR';
  return [
    `## ${ws.name} · destino: ${group.targetBranch}${state}`,
    group.alsoMergedInto.length ? `También integrado en: ${group.alsoMergedInto.join(', ')}` : '',
    mainBranchLine(group.defaultBranch),
    ...origin,
    `Archivos${contains ? ` con «${filter.contains}»` : ''}: ${matching.length}${contains ? ` de ${ws.files.length}` : ''}`,
    ...ordered.slice(0, max).map((path) => `- [${typeOf.get(path)}] ${path}`),
    ordered.length > max
      ? `…y ${ordered.length - max} archivo(s) más: fíltralos con hu_changes (repo y contains).`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}
