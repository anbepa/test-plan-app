import type { HUData } from '@domain/models/hu-data.model';
import type { RiskStrategyData } from '@domain/models/general-sections.model';

export function createEmptyRisk(): RiskStrategyData {
  return {
    probabilidadDe: '',
    puedeOcurrir: '',
    loQuePodriaOcasionar: '',
    impacto: '',
    probabilidad: '',
    positiveScenarios: ['', ''],
    alternateScenarios: [''],
  };
}

/** Opciones de la pantalla de riesgos: se guarda el texto completo, no solo el número. */
export const RISK_IMPACT: Record<number, string> = {
  1: '1 - Ninguno',
  2: '2 - Bajo',
  3: '3 - Moderado',
  4: '4 - Alto',
  5: '5 - Crítico',
};
export const RISK_PROBABILITY: Record<number, string> = {
  25: '25% - Poca posibilidad de ocurrir',
  50: '50% - Puede ocurrir',
  75: '75% - Gran posibilidad de ocurrir',
  100: '100% - Ocurrido (Issue)',
};

/** Convierte la respuesta de la IA en el formulario del riesgo, sin repetir escenarios. */
export function riskFromAiResponse(response: unknown, scenarioOptions: string[]): RiskStrategyData {
  const r = response as Record<string, unknown> | null | undefined;
  // Los escenarios ya usados (en cualquiera de las dos listas) no se repiten.
  const used = new Set<string>();
  const normScenarios = (raw: unknown, min: number) => {
    const arr = (Array.isArray(raw) ? raw : []).map((s) => (s ?? '').toString().trim()).filter(Boolean);
    const resolved: string[] = [];

    for (const s of arr) {
      const match = matchScenarioOption(s, scenarioOptions, used);
      if (match) {
        resolved.push(match);
        used.add(match);
      }
      // Sin coincidencia: se descarta en lugar de poner un escenario sin relación.
    }

    // La pantalla exige un mínimo: se completa con escenarios disponibles no usados.
    while (resolved.length < min) {
      const next = scenarioOptions.find((o) => !used.has(o)) ?? '';
      if (next) used.add(next);
      resolved.push(next);
    }

    return resolved;
  };

  return {
    probabilidadDe: pickAiField(r, ['probabilidadDe', 'evento', 'riesgo']),
    puedeOcurrir: pickAiField(r, ['puedeOcurrir', 'causa']),
    loQuePodriaOcasionar: pickAiField(r, ['loQuePodriaOcasionar', 'consecuencia', 'impacto']),
    impacto: RISK_IMPACT[Number(pickAiField(r, ['impactLevel', 'impacto_nivel']))] || '',
    probabilidad: RISK_PROBABILITY[Number(pickAiField(r, ['probabilityLevel', 'probabilidad']))] || '',
    positiveScenarios: normScenarios(r?.['positiveScenarios'] ?? r?.['escenariosPositivos'], 2),
    alternateScenarios: normScenarios(r?.['alternateScenarios'] ?? r?.['escenariosAlternos'], 1),
  };
}

/**
 * Lee un campo del JSON de la IA tolerando variantes del nombre
 * (tildes, mayúsculas, guiones bajos) o un sinónimo.
 */
function pickAiField(r: unknown, names: string[]): string {
  if (!r || typeof r !== 'object') return '';
  const norm = (k: string) =>
    k
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');
  const byKey = new Map(Object.entries(r).map(([k, v]) => [norm(k), v] as const));
  for (const n of names) {
    const v = byKey.get(norm(n));
    if (v !== undefined && v !== null && typeof v !== 'object' && `${v}`.trim()) return `${v}`.trim();
  }
  return '';
}

/** Resumen del riesgo ya registrado, para que la IA no lo repita. */
export function riskSummaryForAi(r: RiskStrategyData): string[] {
  if (!r?.probabilidadDe?.trim()) return [];
  return [
    `Evento: ${r.probabilidadDe.trim()} | Causa: ${(r.puedeOcurrir || '').trim()} | Consecuencia: ${(r.loQuePodriaOcasionar || '').trim()}`,
  ];
}

/**
 * Empareja el escenario devuelto por la IA con una opción de la lista:
 * exacto → contenido → mayor coincidencia de palabras (≥ 60%).
 */
function matchScenarioOption(aiText: string, scenarioOptions: string[], used: Set<string>): string | null {
  const norm = (t: string) =>
    t
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/^\s*\d+\s*[.)-]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
  const target = norm(aiText);
  if (!target) return null;
  const options = scenarioOptions.filter((o) => !used.has(o));

  const exact = options.find((o) => norm(o) === target);
  if (exact) return exact;

  const contained = options.find((o) => {
    const on = norm(o);
    return on.includes(target) || target.includes(on) || on.endsWith(target);
  });
  if (contained) return contained;

  const words = (t: string) => new Set(t.split(/[^a-z0-9ñ]+/).filter((w) => w.length > 2));
  const tw = words(target);
  let best: string | null = null;
  let bestScore = 0;
  for (const o of options) {
    const ow = words(norm(o));
    if (!ow.size || !tw.size) continue;
    let common = 0;
    tw.forEach((w) => {
      if (ow.has(w)) common++;
    });
    const score = common / Math.min(tw.size, ow.size);
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  return bestScore >= 0.6 ? best : null;
}

/** Escenarios de las HUs del plan que se pueden asociar al riesgo ("id - título", máximo 40). */
export function riskScenarioOptions(huList: HUData[]): string[] {
  const all = huList.flatMap((hu) => {
    const detailed = (hu.detailedTestCases || []).map((tc) => tc.title?.trim()).filter((t): t is string => Boolean(t));
    if (detailed.length) return detailed.map((t) => `${hu.id} - ${t}`);
    return (hu.generatedTestCaseTitles || '')
      .split(/\r?\n|\|/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((t) => `${hu.id} - ${t}`);
  });
  return Array.from(new Set(all)).slice(0, 40);
}
