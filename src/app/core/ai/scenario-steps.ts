import type { TestCaseStep } from '@domain/models/hu-data.model';

/**
 * Normalización de los pasos que devuelve la IA (mismo comportamiento que tenía el generador):
 * acepta arreglos de textos u objetos, texto con saltos de línea o `;`, y objetos con `steps`.
 * Siempre devuelve al menos un paso y los numera desde 1.
 */

const FALLBACK_STEPS: TestCaseStep[] = [{ numero_paso: 1, accion: 'Paso no descrito' }];

function actionText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

const ACTION_KEYS = ['accion', 'action', 'paso', 'step', 'description', 'descripcion'];
const NUMBER_KEYS = ['numero_paso', 'step_number', 'number'];

/** Primer valor definido (no null ni undefined) entre las llaves, como una cadena de `??`. */
function firstDefined(obj: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) if (obj[key] !== null && obj[key] !== undefined) return obj[key];
  return undefined;
}

function stepFrom(step: unknown, index: number): TestCaseStep | null {
  if (typeof step === 'string') {
    const clean = step.replace(/^\s*\d+[.)-]?\s*/, '').trim();
    return clean ? { numero_paso: index + 1, accion: clean } : null;
  }
  if (!step || typeof step !== 'object') return null;
  const s = step as Record<string, unknown>;
  const action = actionText(firstDefined(s, ACTION_KEYS));
  if (!action) return null;
  const n = Number(firstDefined(s, NUMBER_KEYS) ?? index + 1);
  return { numero_paso: Number.isFinite(n) && n > 0 ? n : index + 1, accion: action };
}

function fromArray(steps: unknown[]): TestCaseStep[] {
  return steps
    .map(stepFrom)
    .filter((s): s is TestCaseStep => !!s && !!s.accion && s.accion.trim().length > 0)
    .map((s, index) => ({ numero_paso: index + 1, accion: s.accion }));
}

const orFallback = (steps: TestCaseStep[]) => (steps.length ? steps : FALLBACK_STEPS.map((s) => ({ ...s })));

export function normalizeSteps(raw: unknown): TestCaseStep[] {
  if (Array.isArray(raw)) return orFallback(fromArray(raw));
  if (typeof raw === 'string') {
    const lines = raw
      .split(/\r?\n|;+/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length) return fromArray(lines);
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj['steps'])) return orFallback(fromArray(obj['steps']));
    const values = Object.values(obj).filter((v) => typeof v === 'string' || typeof v === 'object');
    if (values.length) return orFallback(fromArray(values));
  }
  return FALLBACK_STEPS.map((s) => ({ ...s }));
}

/** Pasos de un caso de la IA: acepta los distintos nombres del campo. */
export function rawStepsOf(tc: Record<string, unknown>): unknown {
  return tc['steps'] ?? tc['stepByStep'] ?? tc['step_by_step'] ?? tc['pasoAPaso'] ?? tc['pasos'] ?? tc['procedure'];
}

/** "1. Título" por línea (o el aviso de que no hubo escenarios). */
export function formatScenarioTitles(titles: readonly string[]): string {
  if (!titles?.length) return 'No se generaron escenarios.';
  return titles.map((t, i) => `${i + 1}. ${t}`).join('\n');
}
