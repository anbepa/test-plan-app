import type { AzureAppSearchResult } from '@domain/models/code-agent.model';
import { CODE_AGENT_PROMPTS } from '../config/code-agent-prompts.config';
import { quotedTexts, rankFiles, TEST_FILE } from './code-agent-files.utils';
import { CODE_AGENT_BUDGET } from './code-agent-types';

interface LocateDeps {
  search: (terms: string[]) => Promise<AzureAppSearchResult['matches']>;
  /** Lee un rango de un archivo y anota en `reviewed` el que sí pudo leer. */
  readFile: (repo: string, path: string, startLine: number, endLine: number) => Promise<string>;
  onStart: (total: number) => void;
}

/** Líneas que se leen alrededor del texto encontrado (la condición de un botón suele ir antes o justo después). */
const LINES_BEFORE = 20;
const LINES_AFTER = 40;

/**
 * Ubica en el aplicativo los textos de pantalla que piden los criterios y lee el código de los más afines al
 * módulo de la HU. Lo que ya existía no está en los cambios de la HU: sin esto, el agente lo daba por
 * "SIN EVIDENCIA" sin haberlo buscado, y con solo la ruta casi nunca lo leía. Devuelve el bloque del prompt o ''.
 */
export async function locateQuotedTexts(deps: LocateDeps, criteria: string, keywords: string[]): Promise<string> {
  const terms = quotedTexts(criteria || '', CODE_AGENT_BUDGET.quotedTexts);
  if (!terms.length) return '';
  deps.onStart(terms.length);
  const batches = [terms.slice(0, 4), terms.slice(4)].filter((batch) => batch.length);
  const found = (await Promise.all(batches.map((batch) => deps.search(batch).catch(() => [])))).flat();
  const matches = found.filter((match) => !TEST_FILE.test(match.path));
  // El mismo texto («Ver detalle») está en muchas pantallas: primero las del módulo que tocó la HU.
  const order = rankFiles([...new Set(matches.map((match) => match.path))], keywords);
  const byTerm = terms.map((term) =>
    matches
      .filter((match) => match.text.toLowerCase().includes(term.toLowerCase()))
      .sort((a, b) => order.indexOf(a.path) - order.indexOf(b.path)),
  );
  const lines = byTerm.flatMap((list, index) =>
    list
      .slice(0, CODE_AGENT_BUDGET.quotedTextMatches)
      .map(
        (match) => `- “${terms[index]}” → ${match.repositoryName}:${match.path}:${match.line}: ${match.text.trim()}`,
      ),
  );
  if (!lines.length) return '';

  const best = byTerm.flatMap((list) => list.slice(0, 1));
  const files = [...new Map(best.map((match) => [`${match.repositoryName}:${match.path}`, match])).values()];
  const snippets = await Promise.all(
    files
      .slice(0, CODE_AGENT_BUDGET.quotedTextFiles)
      .map(({ repositoryName, path, line }) =>
        deps.readFile(repositoryName, path, Math.max(1, line - LINES_BEFORE), line + LINES_AFTER).catch(() => ''),
      ),
  );
  return CODE_AGENT_PROMPTS.LOCATED_TEXTS(
    lines,
    snippets.filter((snippet) => snippet && !/^(===[^\n]*\n)?ERROR/.test(snippet)),
  );
}
