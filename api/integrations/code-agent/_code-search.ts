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

export { cleanSearchTerms, matchingLines, rankMatches };
