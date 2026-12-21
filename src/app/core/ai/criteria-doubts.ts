import { NormalizedGroup } from './criteria-normalizer';

/** Duda abierta de un criterio (nota que dejó la interpretación de criterios). */
export interface CriterionDoubt {
  /** Criterio afectado (CA-xx). */
  id: string;
  question: string;
}

export function doubtsOfCriteria(groups: readonly NormalizedGroup[]): CriterionDoubt[] {
  return groups
    .flatMap((g) => g.criteria)
    .filter((c) => c.note.trim())
    .map((c) => ({ id: c.id, question: c.note.trim() }));
}

const DOUBT_MARK = 'Pendiente de confirmar con el área funcional:';

/** La duda en lenguaje funcional: sin signos de interrogación ni marcas, como afirmación pendiente. */
export function doubtAsStatement(question: string): string {
  const t = String(question || '')
    .replace(/[¿?]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;:]+$/, '');
  return t ? t.charAt(0).toLowerCase() + t.slice(1) : '';
}

/**
 * Agrega al final de las precondiciones de cada escenario la duda del criterio que cubre
 * («Pendiente de confirmar con el área funcional: …»). Determinista e idempotente.
 */
export function applyDoubtsToScenarios<T extends { coveredCriteria?: string[]; preconditions: string }>(
  doubts: readonly CriterionDoubt[],
  scenarios: readonly T[],
): T[] {
  if (!doubts.length) return [...scenarios];
  return scenarios.map((s) => {
    const own = doubts.filter(
      (d) =>
        (s.coveredCriteria || []).includes(d.id) &&
        doubtAsStatement(d.question) &&
        !(s.preconditions || '').includes(doubtAsStatement(d.question)),
    );
    if (!own.length) return s;
    const marks = own.map((d) => `${DOUBT_MARK} ${doubtAsStatement(d.question)}.`).join(' ');
    return { ...s, preconditions: `${(s.preconditions || '').trim()} ${marks}`.trim() };
  });
}
