/** Búsqueda de términos en el código: lo común entre Azure Repos y GitHub. */
const { CodeAgentError, redactSecrets, LIMITS } = require('./_code-common.js');

const MAX_LINES_PER_FILE = 3;

/** Términos de search_code en minúscula (mín. 2 caracteres, hasta 8). */
function cleanSearchTerms(terms) {
  const clean = (Array.isArray(terms) ? terms : [terms])
    .map((term) => String(term || '').trim().toLowerCase())
    .filter((term) => term.length >= 2)
    .slice(0, 8);
  if (!clean.length) throw new CodeAgentError(400, 'Debes indicar al menos un término de búsqueda.');
  return clean;
}

/** Primeras líneas del archivo que contienen algún término, con 1 línea de contexto. */
function matchingLines(content, terms) {
  const lowered = terms.map((term) => term.toLowerCase());
  const lines = redactSecrets(content).split(/\r?\n/);
  const found = [];
  for (let index = 0; index < lines.length && found.length < MAX_LINES_PER_FILE; index++) {
    const line = lines[index].toLowerCase();
    if (!lowered.some((term) => line.includes(term))) continue;
    const context = lines.slice(Math.max(0, index - 1), index + 2).map((text) => text.trim().slice(0, 200)).join(' ⏎ ');
    found.push({ line: index + 1, text: context });
  }
  return found;
}

const isTest = (path) => /(^|\/)(test|tests|__tests__)(\/|$)|\.(spec|test)\.|Test\.java$/i.test(path);

/** Código productivo primero (las pruebas solo confirman), hasta el tope de coincidencias. */
function rankMatches(matches) {
  return matches
    .sort((a, b) => Number(isTest(a.path)) - Number(isTest(b.path))
      || a.repositoryName.localeCompare(b.repositoryName) || a.path.localeCompare(b.path) || a.line - b.line)
    .slice(0, LIMITS.maxAppSearchMatches);
}

module.exports = { cleanSearchTerms, matchingLines, rankMatches };
