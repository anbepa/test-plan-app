import type { ChatMessage } from './code-agent-types';

/** Texto del contexto técnico: etiquetas, equivalencias, secciones y veredictos del juez (funciones puras). */

/**
 * Corrige de forma determinista la etiqueta (CAMBIO HU) de los comportamientos
 * RT: si ninguna de sus citas archivo:línea cae en líneas cambiadas por la HU
 * (o el archivo no está en los cambios), pasa a (EXISTENTE). Solo degrada: un
 * RT mal marcado como cambio genera casos redundantes; uno existente no.
 */
export function reconcileChangeLabels(context: string, changedPaths: string[], diffs: Map<string, string>): string {
  const changedLinesCache = new Map<string, Set<number>>();
  const changedLines = (path: string): Set<number> | null => {
    const diff = diffs.get(path);
    if (!diff) return null;
    if (!changedLinesCache.has(path)) changedLinesCache.set(path, collectChangedLines(diff));
    return changedLinesCache.get(path)!;
  };
  // Admite nombres abreviados ("UseCase.java" → ".../ReceivableAndSpecialUseCase.java").
  const findChanged = (cited: string): string | undefined => {
    const name = cited.toLowerCase();
    return changedPaths.find((path) => (path.toLowerCase().split('/').pop() || '').endsWith(name));
  };

  return context
    .split('\n')
    .map((line) => {
      if (!/^\s*[-*]\s*\[RT-\d+\]\s*\(CAMBIO HU\)/.test(line)) return line;
      const source = line.match(/\bFuentes?:\s*(.*)$/i)?.[1] || '';
      const refs = [...source.matchAll(/([\w./…-]+\.[a-z]{2,10}):([\d,\s–-]+)/gi)];
      if (!refs.length) return line;

      let lastFile = '';
      const touchesChange = refs.some(([, file, ranges]) => {
        lastFile =
          file
            .replace(/^…|\.{3}/g, '')
            .split('/')
            .pop() || file;
        const path = findChanged(lastFile);
        if (!path) return false;
        const lines = changedLines(path);
        if (!lines) return true; // archivo cambiado sin diff visto: no se puede descartar
        return ranges.split(',').some((range) => {
          const [from, to = from] = range
            .trim()
            .split(/[–-]/)
            .map((n) => Number(n));
          if (!from) return false;
          for (let n = from; n <= (to || from); n++) if (lines.has(n)) return true;
          return false;
        });
      });
      return touchesChange ? line : line.replace('(CAMBIO HU)', '(EXISTENTE)');
    })
    .join('\n');
}

/** Números de línea agregados (±1), junto a eliminadas, y los de las eliminadas en el archivo base. */
function collectChangedLines(diff: string): Set<number> {
  const changed = new Set<number>();
  let pendingRemoval = false;
  let previous = 0;
  for (const raw of diff.split('\n')) {
    // Las citas de líneas eliminadas suelen usar la numeración del archivo base.
    const removed = raw.match(/^-\s*base\s+(\d+)\|/);
    if (removed) {
      changed.add(Number(removed[1]));
      pendingRemoval = true;
      continue;
    }
    const match = raw.match(/^([+ ])\s*(\d+)\|/);
    if (!match) continue;
    const lineNumber = Number(match[2]);
    if (match[1] === '+') [lineNumber - 1, lineNumber, lineNumber + 1].forEach((n) => changed.add(n));
    if (pendingRemoval) {
      [previous, lineNumber].forEach((n) => n && changed.add(n));
      pendingRemoval = false;
    }
    previous = lineNumber;
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Matriz criterios ↔ código (juez)
// ---------------------------------------------------------------------------

const RULE_LINE = /^\s*[-*]\s*\[(RT-\d+)\]\s*\((CAMBIO HU|EXISTENTE)\)\s*(.*)$/;

/** Secciones "## Título" del contexto, en orden. */
const EQUIVALENCE_LINE = /^(\s*[-*]\s*)(.+?)\s*=\s*(.+?)\s*Evidencias?:\s*(.*)$/i;
const CODE_TOKEN = /\b[A-Z][A-Z0-9_]+\b|\b\d+\b/g;

/**
 * Una equivalencia solo vale si su evidencia literal contiene el código y cada
 * número o código del significado (p. ej. "Modalidad 7 = DFFIS" exige un 7 junto
 * a DFFIS en la cita). Si no, el modelo la dedujo por posición o parecido y se
 * marca "no confirmada" para que la generación no la use.
 */
export function validateEquivalences(context: string): string {
  const sections = splitSections(context);
  const target = sections.find((item) => /equivalencias de códigos/i.test(item.title));
  if (!target?.body) return context;

  const body = target.body
    .split('\n')
    .flatMap(splitCompoundEquivalence)
    .map((line) => {
      const match = line.match(EQUIVALENCE_LINE);
      if (!match || /no confirmad/i.test(match[3])) return line;
      const evidence = (match[4].match(/`[^`]+`/g) || []).join(' ');
      // Del código se exige todo; del significado, números y códigos (no siglas cortas como "ME").
      const meaningTokens = (match[3].match(CODE_TOKEN) || []).filter((token) => /\d/.test(token) || token.length >= 4);
      const missing = [...new Set([...(match[2].match(CODE_TOKEN) || []), ...meaningTokens])].filter(
        (token) => !new RegExp(`(^|[^A-Za-z0-9_])${token}([^A-Za-z0-9_]|$)`).test(evidence),
      );
      if (evidence && !missing.length) return line;
      const reason = evidence ? `la evidencia citada no contiene ${missing.join(', ')}` : 'sin evidencia literal';
      return `${match[1]}${match[2].trim()} = no confirmada (${reason}).`;
    })
    .join('\n');

  return context.replace(target.body, body);
}

/**
 * "- Tipos: 1 = ABC, 2 = no confirmada. Evidencia: …" → una línea por par,
 * cada una con la misma evidencia, para validar cada equivalencia por separado.
 */
function splitCompoundEquivalence(line: string): string[] {
  const match = line.match(/^(\s*[-*]\s*)(?:([^:=]+):\s*)?(.+?)\s*(Evidencias?:.*)?$/i);
  if (!match || (match[3].match(/=/g) || []).length < 2) return [line];
  const label = (match[2] || '').trim().replace(/es$|s$/i, '');
  return match[3].split(/[,;]\s*(?=[^,;=]+=)/).map((pair) => {
    const [key, value] = pair.split('=').map((part) => part.trim().replace(/\.$/, ''));
    return `${match[1]}${label ? `${label} ` : ''}${key} = ${value}.${match[4] ? ` ${match[4]}` : ''}`;
  });
}

/** Solo las líneas con forma de receta ("- Dato: … | …"). */
export function recipeLines(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s*Dato:.*\|/i.test(line))
    .join('\n');
}

/** Reemplaza el cuerpo de una sección (o la agrega tras el flujo); sin cuerpo nuevo, no cambia nada. */
export function replaceSection(context: string, title: string, body: string): string {
  if (!body.trim()) return context;
  const sections = splitSections(context);
  const index = sections.findIndex((item) => item.title.toLowerCase() === title.toLowerCase());
  if (index >= 0) sections[index] = { title: sections[index].title, body };
  else
    sections.splice(Math.max(sections.findIndex((item) => /flujo de ejecución/i.test(item.title)) + 1, 0), 0, {
      title,
      body,
    });
  return sections.map((item) => (item.title ? `## ${item.title}\n${item.body}` : item.body)).join('\n\n');
}

export function splitSections(text: string): { title: string; body: string }[] {
  return text
    .split(/\n(?=##\s)/)
    .map((chunk) => {
      const match = chunk.match(/^##\s*([^\n]*)\n?([\s\S]*)$/);
      return match ? { title: match[1].trim(), body: match[2].trim() } : { title: '', body: chunk.trim() };
    })
    .filter((section) => section.title || section.body);
}

export const section = (sections: { title: string; body: string }[], name: RegExp) =>
  sections.find((item) => name.test(item.title))?.body || '';

/** Lo que necesita el juez: flujo, reglas con código literal y búsquedas sin resultado. */
export function judgeFacts(agentContext: string): string {
  const sections = splitSections(agentContext);
  return sections
    .filter((item) =>
      /flujo de ejecución|equivalencias de códigos|reglas del código|búsquedas sin resultado/i.test(item.title),
    )
    .map((item) => `## ${item.title}\n${item.body}`)
    .join('\n\n');
}

/**
 * Matriz final: la cobertura del juez (con sus reglas resueltas a archivo:línea)
 * y, de forma determinista, los comportamientos (RT) que ningún criterio usa.
 */
export function buildCriteriaContext(agentContext: string, judgeOutput: string): string {
  const sections = splitSections(agentContext);
  const rules = new Map<string, { tag: string; text: string; source: string }>();
  section(sections, /reglas del código/i)
    .split('\n')
    .forEach((line) => {
      const match = line.match(RULE_LINE);
      if (!match) return;
      const source = match[3].match(/\bFuentes?:\s*(.*)$/i)?.[1]?.trim() || '';
      const text = match[3]
        .replace(/\s*\bFuentes?:.*$/i, '')
        .replace(/\s*C[oó]digo:\s*`[^`]*`\.?/i, '')
        .trim();
      rules.set(match[1], { tag: match[2], text, source });
    });

  const used = new Set<string>();
  const coverage = judgeOutput
    .split('\n')
    .filter((line) => /^\s*[-*]\s*\[CA-\d+\]/.test(line))
    .map((line) => {
      const refs = line.match(/\bReglas?:\s*([^\n]*)$/i)?.[1] || '';
      const ids = refs.match(/RT-\d+/g) || [];
      ids.forEach((id) => used.add(id));
      const sources = [...new Set(ids.map((id) => rules.get(id)?.source).filter(Boolean))];
      const base = line.replace(/\s*\bReglas?:\s*[^\n]*$/i, '').trim();
      return sources.length ? `${base} Fuente: ${sources.join('; ')}` : base;
    });

  if (!coverage.length) return agentContext;

  const uncovered = [...rules.entries()]
    .filter(([id]) => !used.has(id))
    .sort(([, a], [, b]) => (a.tag === b.tag ? 0 : a.tag === 'CAMBIO HU' ? -1 : 1))
    .map(([id, rule]) => `- [${id}] (${rule.tag}) ${rule.text}${rule.source ? ` Fuente: ${rule.source}` : ''}`);

  const keep = (name: RegExp, title: string) => {
    const body = section(sections, name);
    return body ? `## ${title}\n${body}` : '';
  };

  return [
    keep(/resumen técnico/i, 'Resumen técnico'),
    keep(/flujo de ejecución/i, 'Flujo de ejecución real'),
    keep(/receta de datos/i, 'Receta de datos'),
    keep(/equivalencias de códigos/i, 'Equivalencias de códigos'),
    `## Cobertura de criterios en el código\n${coverage.join('\n')}`,
    `## Comportamientos del código no cubiertos por los criterios\n${uncovered.length ? uncovered.join('\n') : 'Ninguno relevante'}`,
    keep(/datos de prueba/i, 'Datos de prueba sugeridos'),
    keep(/hallazgos para el diseño/i, 'Hallazgos para el diseño de pruebas'),
    keep(/archivos revisados/i, 'Archivos revisados'),
  ]
    .filter(Boolean)
    .join('\n\n');
}

const STATUS_SEVERITY = ['PARCIAL', 'DIFERENTE', 'SIN EVIDENCIA', 'IMPLEMENTADO'];
const CA_STATUS = /^(\s*[-*]\s*\[(CA-\d+)\][^\n]*?→\s*)(IMPLEMENTADO|PARCIAL|DIFERENTE|SIN EVIDENCIA)\b/;

/**
 * Combina varios veredictos del juez: el estado de cada CA es el de la mayoría
 * (empate → el más prudente: un ⚠ de más cuesta menos que un defecto sin
 * detectar) y el texto sale del veredicto que más coincide con la mayoría.
 */
/**
 * Vista compacta del historial para cada vuelta: los resultados de herramientas de vueltas
 * anteriores a las últimas KEEP_RECENT_TOOL_RESULTS se recortan (el modelo ya sacó sus conclusiones
 * de ahí y los archivos se pueden volver a pedir). No modifica `messages`: la exploración y los
 * archivos revisados no cambian; solo se reenvía menos texto viejo en cada llamada.
 */
export const KEEP_RECENT_TOOL_RESULTS = 6;
export const OLD_TOOL_RESULT_CHARS = 2500;
export function compactOldToolResults(messages: ChatMessage[]): ChatMessage[] {
  const toolIndexes = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
  const old = new Set(toolIndexes.slice(0, Math.max(0, toolIndexes.length - KEEP_RECENT_TOOL_RESULTS)));
  if (!old.size) return messages;
  return messages.map((m, i) => {
    const content = typeof m.content === 'string' ? m.content : '';
    if (!old.has(i) || content.length <= OLD_TOOL_RESULT_CHARS) return m;
    return {
      ...m,
      content: `${content.slice(0, OLD_TOOL_RESULT_CHARS)}\n…[resultado anterior recortado; vuelve a pedirlo si lo necesitas]`,
    };
  });
}

export function mergeJudgeVotes(outputs: string[]): string {
  const parsed = outputs
    .map((output) => {
      const lines = output.split('\n').filter((line) => CA_STATUS.test(line));
      return {
        lines,
        statuses: new Map(
          lines.map((line) => {
            const m = line.match(CA_STATUS)!;
            return [m[2], m[3]] as [string, string];
          }),
        ),
      };
    })
    .filter((vote) => vote.lines.length);
  if (!parsed.length) return outputs[0] || '';

  // Solo votan los veredictos con el número de criterios más frecuente.
  const counts = new Map<number, number>();
  parsed.forEach((vote) => counts.set(vote.lines.length, (counts.get(vote.lines.length) || 0) + 1));
  const modal = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const voters = parsed.filter((vote) => vote.lines.length === modal);

  const majority = new Map<string, string>();
  for (const id of voters[0].statuses.keys()) {
    const tally = new Map<string, number>();
    voters.forEach((vote) => {
      const status = vote.statuses.get(id);
      if (status) tally.set(status, (tally.get(status) || 0) + 1);
    });
    const best = [...tally.entries()].sort(
      (a, b) => b[1] - a[1] || STATUS_SEVERITY.indexOf(a[0]) - STATUS_SEVERITY.indexOf(b[0]),
    )[0];
    majority.set(id, best[0]);
  }

  const agreement = (vote: (typeof voters)[number]) =>
    [...majority].filter(([id, status]) => vote.statuses.get(id) === status).length;
  const base = voters.reduce((best, vote) => (agreement(vote) > agreement(best) ? vote : best));
  return [
    '## Cobertura de criterios en el código',
    ...base.lines.map((line) => {
      const id = line.match(CA_STATUS)![2];
      return line.replace(CA_STATUS, `$1${majority.get(id)}`);
    }),
  ].join('\n');
}
/** Aviso para la IA cuando GitHub no dejó buscar algunos términos: no son "no encontrados". */
export function limitedNotice(limitedTerms: string[]): string {
  if (!limitedTerms.length) return '';
  return (
    `\nBÚSQUEDA NO DISPONIBLE para: ${limitedTerms.join(', ')} (GitHub limitó las búsquedas de código por minuto). ` +
    'NO concluyas que no existen ni los marques "no verificable en el repositorio": anótalos como "pendiente de verificar (búsqueda limitada)" ' +
    'o búscalos con otros términos más adelante.'
  );
}
