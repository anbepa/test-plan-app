/** Búsqueda de términos en el código: lo común entre Azure Repos y GitHub. */
import { CodeAgentError, redactSecrets, LIMITS } from './_code-common';

const MAX_LINES_PER_FILE = 3;

/** Lo que rankMatches necesita de cada coincidencia. */
export interface RankedMatch {
  repositoryName: string;
  path: string;
  line: number;
}

/** Términos de search_code en minúscula (mín. 2 caracteres, hasta 8). */
function cleanSearchTerms(terms: unknown): string[] {
  const clean = (Array.isArray(terms) ? terms : [terms])
    .map((term: unknown) => String(term || '').trim().toLowerCase())
    .filter((term) => term.length >= 2)
    .slice(0, 8);
  if (!clean.length) throw new CodeAgentError(400, 'Debes indicar al menos un término de búsqueda.');
  return clean;
}

/** Primeras líneas del archivo que contienen algún término, con 1 línea de contexto. */
function matchingLines(content: string, terms: string[]): { line: number; text: string }[] {
  const lowered = terms.map((term) => term.toLowerCase());
  const lines = redactSecrets(content).split(/\r?\n/);
  const found: { line: number; text: string }[] = [];
  for (let index = 0; index < lines.length && found.length < MAX_LINES_PER_FILE; index++) {
    const line = lines[index].toLowerCase();
    if (!lowered.some((term) => line.includes(term))) continue;
    const context = lines.slice(Math.max(0, index - 1), index + 2).map((text) => text.trim().slice(0, 200)).join(' ⏎ ');
    found.push({ line: index + 1, text: context });
  }
  return found;
}

const isTest = (path: string) => /(^|\/)(test|tests|__tests__)(\/|$)|\.(spec|test)\.|Test\.java$/i.test(path);

/** Código productivo primero (las pruebas solo confirman), hasta el tope de coincidencias. */
function rankMatches<T extends RankedMatch>(matches: T[]): T[] {
  return matches
    .sort((a, b) => Number(isTest(a.path)) - Number(isTest(b.path))
      || a.repositoryName.localeCompare(b.repositoryName) || a.path.localeCompare(b.path) || a.line - b.line)
    .slice(0, LIMITS.maxAppSearchMatches);
}

/** Primero las líneas con el término como palabra completa («tbl_a» antes que «tbl_a_detalle»). */
function exactFirst<T extends { text: string }>(rows: T[], term: string): T[] {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exact = new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`, 'i');
  return [...rows.filter((row) => exact.test(row.text)), ...rows.filter((row) => !exact.test(row.text))];
}

/** Cuántas líneas distintas hay en cada repo, de más a menos: la muestra es corta y no lo deja ver. */
function linesByRepo(rows: { repo: string; path: string; line: number }[]): { repositoryName: string; lines: number }[] {
  const lines = new Map<string, Set<string>>();
  rows.forEach((row) => {
    const seen = lines.get(row.repo) ?? new Set<string>();
    lines.set(row.repo, seen.add(`${row.path}|${row.line}`));
  });
  return Array.from(lines, ([repositoryName, seen]) => ({ repositoryName, lines: seen.size })).sort((a, b) => b.lines - a.lines);
}

const MAX_READS = 3; // consultas por término cuando la primera llega al tope

/**
 * Todas las líneas de un término, sin dejar repos por fuera: si la consulta llega al tope, se repite solo con los
 * repos que aún no salieron (un repo con muchas coincidencias tapaba a los demás).
 */
async function searchEveryRepo<T extends { repo: string }>(
  repos: string[],
  limit: number,
  search: (repos: string[]) => Promise<T[]>,
): Promise<{ rows: T[]; capped: boolean }> {
  const rows: T[] = [];
  let pending = repos;
  let capped = false;
  for (let read = 0; read < MAX_READS && pending.length; read++) {
    const page = await search(pending);
    rows.push(...page);
    if (page.length < limit) break;
    capped = true;
    const seen = new Set(page.map((row) => row.repo));
    pending = pending.filter((repo) => !seen.has(repo));
  }
  return { rows, capped };
}

export { cleanSearchTerms, exactFirst, linesByRepo, searchEveryRepo, matchingLines, rankMatches };
