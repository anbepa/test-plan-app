interface RawCriterion {
  id?: string;
  text?: string;
  options?: string[];
  note?: string;
}
interface RawGroup {
  title?: string;
  criteria?: RawCriterion[];
  summaries?: { text?: string; covers?: string[] }[];
}

export interface NormalizedCriterion {
  id: string;
  text: string;
  options: string[];
  note: string;
}
export interface NormalizedGroup {
  title: string;
  criteria: NormalizedCriterion[];
  summaries: { text: string; covers: string[] }[];
  /** Glosario del funcional (qué es y cómo se origina cada término): guía para preparar datos, no son criterios. */
  definitions?: { term: string; text: string }[];
}

export const DEFINITIONS_TITLE = 'Definiciones (para preparar datos de prueba; no son criterios)';

const CRITERION_LINE = /^\s*-\s*\*\*(CA-\d{2,})\*\*\s/;

/** true si el texto ya es una lista normalizada (no se vuelve a interpretar). */
export function isNormalizedCriteria(text: string): boolean {
  return (text || '').split('\n').some((line) => CRITERION_LINE.test(line));
}

/** Ids CA-xx de una lista normalizada, en orden. */
/**
 * Criterios limpios en una línea cada uno ("CA-01: texto [Opciones: …]"), con
 * sus IDs reales. Títulos, interpretaciones y definiciones no son criterios.
 * Devuelve [] si el texto no está normalizado.
 */
export function compactNormalizedCriteria(text: string): string[] {
  const out: string[] = [];
  for (const line of (text || '').split('\n')) {
    const crit = line.match(/^\s*-\s*\*\*(CA-\d{2,})\*\*\s+(.*)$/);
    if (crit) {
      out.push(`${crit[1]}: ${crit[2].trim()}`);
      continue;
    }
    const opts = line.match(/^\s+-\s*Opciones:\s*(.*)$/i);
    if (opts && out.length) out[out.length - 1] += ` [Opciones: ${opts[1].trim()}]`;
  }
  return out;
}

export function criteriaIds(text: string): string[] {
  return (text || '')
    .split('\n')
    .map((line) => line.match(CRITERION_LINE)?.[1])
    .filter((id): id is string => !!id);
}

/** Lee la respuesta del modelo; renumera de forma continua para que los ids sean estables. */
export function parseNormalizedCriteria(raw: string): NormalizedGroup[] {
  let data: { groups?: RawGroup[]; definitions?: { term?: string; text?: string }[] };
  try {
    data = JSON.parse(String(raw || '').replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''));
  } catch {
    return [];
  }
  const renumber = new Map<string, string>();
  let next = 1;
  const groups = (data.groups || []).map((group) => ({
    title: String(group.title || '')
      .trim()
      .replace(/:\s*$/, ''),
    criteria: (group.criteria || [])
      .filter((criterion) => String(criterion.text || '').trim())
      .map((criterion) => {
        const id = `CA-${String(next++).padStart(2, '0')}`;
        if (criterion.id) renumber.set(criterion.id, id);
        return {
          id,
          text: String(criterion.text).trim(),
          options: (criterion.options || []).map((option) => String(option).trim()).filter(Boolean),
          note: String(criterion.note || '').trim(),
        };
      }),
    summaries: (group.summaries || [])
      .filter((summary) => String(summary.text || '').trim())
      .map((summary) => ({
        text: String(summary.text).trim(),
        covers: (summary.covers || []).map((id) => renumber.get(id) || id),
      })),
  }));
  const definitions = (data.definitions || [])
    .map((item) => ({ term: String(item.term || '').trim(), text: String(item.text || '').trim() }))
    .filter((item) => item.text);
  const result: NormalizedGroup[] = groups.filter((group) => group.criteria.length || group.summaries.length);
  if (definitions.length) result.push({ title: DEFINITIONS_TITLE, criteria: [], summaries: [], definitions });
  return result;
}

/** Lista numerada en markdown: un CA-xx por criterio verificable. */
export function formatNormalizedCriteria(groups: NormalizedGroup[]): string {
  return groups
    .map((group) =>
      [
        group.title ? `### ${group.title}` : '',
        ...group.criteria.flatMap((criterion) => [
          `- **${criterion.id}** ${criterion.text}`,
          criterion.options.length ? `  - Opciones: ${criterion.options.join('; ')}` : '',
        ]),
        ...group.summaries.map(
          (summary) =>
            `- Resumen${summary.covers.length ? ` (se verifica en ${summary.covers.join(', ')})` : ''}: ${summary.text}`,
        ),
        ...(group.definitions || []).map((item) => `- Definición${item.term ? ` — ${item.term}` : ''}: ${item.text}`),
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

/** Comportamientos (CAMBIO HU) que el código agrega y ningún criterio cubre: también requieren cobertura. */
export function uncoveredChangeBehaviorIds(codeContext: string): string[] {
  const section =
    (codeContext || '').split(/^##\s*Comportamientos del código no cubiertos[^\n]*$/m)[1]?.split(/^##\s/m)[0] || '';
  return section
    .split('\n')
    .map((line) => line.match(/^\s*[-*]\s*\[(RT-\d+)\]\s*\(CAMBIO HU\)/)?.[1])
    .filter((id): id is string => !!id);
}

/** Criterios (o comportamientos) sin ningún escenario que los cubra. */
export function uncoveredCriteria(
  criteriaText: string,
  testCases: { coveredCriteria?: string[] }[],
  codeContext: string = '',
): string[] {
  const covered = new Set(testCases.flatMap((testCase) => testCase.coveredCriteria || []));
  return [...criteriaIds(criteriaText), ...uncoveredChangeBehaviorIds(codeContext)].filter((id) => !covered.has(id));
}
