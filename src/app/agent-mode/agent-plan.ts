import { CASE_FIELD_RULES } from '../config/prompts.config';
import { NormalizedGroup } from '../services/ai/criteria-normalizer';
import {
  AgentCriterionCoverage,
  AgentCriterionDoubt,
  AgentHu,
  AgentJudgeResult,
  AgentScenarioType,
  AgentRisk,
  AgentRunContext,
  AgentScenario,
  AgentScenarioStep,
  AgentSections,
  RiskMatrixConfig,
} from './agent-mode.model';

/**
 * Funciones puras del Modo agente: convertir respuestas de la IA, armar el
 * prompt del juez y el HTML que se publica en Azure. Sin Angular ni red.
 */

export function escapeHtml(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toText(value: unknown): string {
  if (Array.isArray(value)) return value.map(toText).filter(Boolean).join('\n');
  return String(value ?? '').trim();
}

function toSteps(raw: unknown): AgentScenarioStep[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n/) : [];
  return list
    .map((item: any) => typeof item === 'string'
      ? item.replace(/^\s*\d+[.)-]\s*/, '').trim()
      : String(item?.accion ?? item?.action ?? item?.paso ?? item?.description ?? '').trim())
    .filter((accion) => !!accion)
    .map((accion, index) => ({ numero_paso: index + 1, accion }));
}

/** Caso de la IA (formato del generador actual) -> escenario del agente. */
export function toAgentScenario(raw: any, index: number): AgentScenario {
  const covered = Array.isArray(raw?.coveredCriteria) ? raw.coveredCriteria : [];
  return {
    id: `esc-${index + 1}`,
    title: toText(raw?.title) || `Escenario ${index + 1}`,
    preconditions: toText(raw?.preconditions),
    steps: toSteps(raw?.steps ?? raw?.stepByStep ?? raw?.pasos),
    expectedResults: toText(raw?.expectedResults ?? raw?.expectedResult ?? raw?.resultadoEsperado),
    coveredCriteria: covered.map((id: unknown) => String(id).trim()).filter(Boolean),
    ...(toScenarioType(raw?.tipo ?? raw?.type) ? { tipo: toScenarioType(raw?.tipo ?? raw?.type) } : {}),
    decision: 'pending',
  };
}

export function toScenarioType(value: unknown): AgentScenarioType | undefined {
  const t = String(value ?? '').toLowerCase();
  if (/ambos|both/.test(t)) return 'ambos';
  if (/neg|alterno|rechazo|error/.test(t)) return 'negativo';
  if (/pos/.test(t)) return 'positivo';
  return undefined;
}

/**
 * Reglas del agente para el generador (se envían como instrucción del analista, así no cambia
 * el prompt de "Generar planes"): criterios numerados como base y tipo de cada escenario.
 */
export const AGENT_GENERATION_RULES = `Los criterios vienen numerados (CA-xx): esa es la normalización; usa esos ids y textos tal cual en "criteriaMap" y "coveredCriteria", sin renumerar, dividir ni fusionar (las líneas "Opciones" son particiones del criterio de arriba; "Resumen" y "Definiciones" no son criterios). Cada caso lleva "tipo": "positivo" | "negativo" | "ambos" (negativo = espera un rechazo, error o bloqueo; ambos = recorre los dos en registros distintos). Por criterio, como máximo un caso positivo y uno negativo.`;

/**
 * Cuenta en código los escenarios positivos/negativos por criterio (sin IA). «ambos» suma en las
 * dos columnas; sin tipo se cuenta aparte.
 */
export function criterionCoverage(ids: readonly string[], scenarios: readonly AgentScenario[]): AgentCriterionCoverage[] {
  const visible = approvedScenarios(scenarios);
  return ids.map((id) => {
    const own = visible.filter((s) => s.coveredCriteria.includes(id));
    return {
      id,
      positivos: own.filter((s) => s.tipo === 'positivo' || s.tipo === 'ambos').length,
      negativos: own.filter((s) => s.tipo === 'negativo' || s.tipo === 'ambos').length,
      sinTipo: own.filter((s) => !s.tipo).length,
    };
  });
}

/**
 * Escenarios que sobran por la regla «máximo un positivo y un negativo por criterio»: de cada
 * criterio con más de uno del mismo tipo se descartan los siguientes, solo si cubren únicamente
 * ese criterio (si cubren otro, descartarlos dejaría ese otro sin su caso).
 */
export function overLimitScenarioIds(ids: readonly string[], scenarios: readonly AgentScenario[]): string[] {
  const visible = approvedScenarios(scenarios);
  const drop = new Set<string>();
  for (const id of ids) {
    for (const side of ['positivo', 'negativo'] as const) {
      const same = visible.filter((s) => s.coveredCriteria.includes(id) && !drop.has(s.id) && (s.tipo === side || s.tipo === 'ambos'));
      same.slice(1).forEach((s) => {
        if (s.tipo === side && s.coveredCriteria.every((c) => c === id)) drop.add(s.id);
      });
    }
  }
  return Array.from(drop);
}

/** Línea compacta de cobertura: "CA-01 +1/−1 · CA-02 +1/−0 · CA-03 sin escenario". */
export function coverageLine(coverage: readonly AgentCriterionCoverage[]): string {
  return coverage.map((c) => {
    if (!c.positivos && !c.negativos && !c.sinTipo) return `${c.id} sin escenario`;
    return `${c.id} +${c.positivos}/−${c.negativos}${c.sinTipo ? ` (${c.sinTipo} sin tipo)` : ''}`;
  }).join(' · ');
}

/**
 * Escenarios aprobados que no declaran ningún criterio de la HU (p. ej. una «Regresión RT-xx» sacada
 * del código). No se borran: impiden la aprobación automática para que una persona decida.
 */
/**
 * Escenario de regresión: nace de un comportamiento «CAMBIO HU» del código que ningún criterio pide
 * (cubre solo ids RT-xx o su título empieza por «Regresión»). No cuenta como cobertura de criterios
 * y el juez no lo evalúa contra los criterios.
 */
export function isRegressionScenario(s: Pick<AgentScenario, 'title' | 'coveredCriteria'>): boolean {
  if (/^\s*regresi[oó]n/i.test(s.title || '')) return true;
  return s.coveredCriteria.length > 0 && s.coveredCriteria.every((c) => /^RT-\d+$/i.test(String(c).trim()));
}

export function outOfScopeScenarios(ids: readonly string[], scenarios: readonly AgentScenario[]): AgentScenario[] {
  if (!ids.length) return [];
  const known = new Set(ids.map((id) => id.toUpperCase()));
  return approvedScenarios(scenarios).filter((s) => !isRegressionScenario(s) && !s.coveredCriteria.some((c) => known.has(String(c).trim().toUpperCase())));
}

/** Clave de la interpretación de criterios: cambia si cambian los criterios en Azure o el prompt. */
export function criteriaCacheKey(rawCriteria: string, promptVersion: string): string {
  const text = `${promptVersion}\u0000${rawCriteria.replace(/\s+/g, ' ').trim()}`;
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return `${promptVersion}:${h.toString(36)}:${text.length}`;
}

/** Dudas de la interpretación: la nota de cada criterio (una frase que termina en pregunta). */
export function doubtsOfCriteria(groups: readonly NormalizedGroup[]): AgentCriterionDoubt[] {
  return groups.flatMap((g) => g.criteria)
    .filter((c) => c.note.trim())
    .map((c) => ({ id: c.id, question: c.note.trim() }));
}

const DOUBT_MARK = 'Pendiente de confirmar con el área funcional:';

/** La duda en lenguaje funcional: sin signos de interrogación ni marcas, como afirmación pendiente. */
export function doubtAsStatement(question: string): string {
  const t = String(question || '').replace(/[¿?]/g, '').replace(/\s+/g, ' ').trim().replace(/[.;:]+$/, '');
  return t ? t.charAt(0).toLowerCase() + t.slice(1) : '';
}

/**
 * Agrega al final de las precondiciones de cada escenario la duda del criterio que cubre, en
 * lenguaje funcional («Pendiente de confirmar con el área funcional: …»). Se hace en código: es
 * determinista y no añade reglas al prompt de generación. Idempotente.
 */
export function applyDoubtsToScenarios<T extends { coveredCriteria?: string[]; preconditions: string }>(doubts: readonly AgentCriterionDoubt[], scenarios: readonly T[]): T[] {
  if (!doubts.length) return [...scenarios];
  return scenarios.map((s) => {
    const own = doubts.filter((d) => (s.coveredCriteria || []).includes(d.id) && doubtAsStatement(d.question) && !(s.preconditions || '').includes(doubtAsStatement(d.question)));
    if (!own.length) return s;
    const marks = own.map((d) => `${DOUBT_MARK} ${doubtAsStatement(d.question)}.`).join(' ');
    return { ...s, preconditions: `${(s.preconditions || '').trim()} ${marks}`.trim() };
  });
}

/** Bloque para la sección «Supuestos»: las dudas abiertas con los escenarios que afectan. */
export function doubtsBlock(doubts: readonly AgentCriterionDoubt[], scenarios: readonly AgentScenario[]): string {
  if (!doubts.length) return '';
  const lines = doubts.map((d) => {
    const titles = approvedScenarios(scenarios).filter((s) => s.coveredCriteria.includes(d.id)).map((s) => s.title);
    return `- ${d.id}: ${d.question}${titles.length ? ` (afecta: ${titles.join('; ')})` : ''}`;
  });
  return `\nDUDAS ABIERTAS PARA EL FUNCIONAL (inclúyelas en Supuestos como supuestos a confirmar):\n${lines.join('\n')}`;
}

/** Escenarios que van al plan (los rechazados se excluyen). */
export function approvedScenarios(scenarios: readonly AgentScenario[] | undefined): AgentScenario[] {
  return (scenarios || []).filter((s) => s.decision !== 'rejected');
}

// ---------------------------------------------------------------------------
// Juez de cobertura
// ---------------------------------------------------------------------------

export const JUDGE_SYSTEM_PROMPT = `Eres un QA Lead que audita matrices de prueba. Respondes solo JSON válido en español.`;

export function buildJudgePrompt(hu: AgentHu, criteria: string, scenarios: readonly AgentScenario[]): string {
  const list = scenarios.map((s, i) =>
    `${i + 1}. ${s.title} [cubre: ${s.coveredCriteria.join(', ') || 'sin declarar'}${s.tipo ? ` · ${s.tipo}` : ''}]`
    + (s.preconditions ? `\n   Precondiciones: ${s.preconditions}` : '')
    + `\n   Pasos:\n${s.steps.map((st) => `     ${st.numero_paso}. ${st.accion}`).join('\n')}`
    + `\n   Resultado esperado (completo):\n${s.expectedResults}`
  ).join('\n');
  return `Evalúa si la matriz de escenarios cubre la historia de usuario.

HU ${hu.id}: ${hu.title}
${hu.description.slice(0, 3000)}

CRITERIOS DE ACEPTACIÓN:
${criteria.slice(0, 5000)}

ESCENARIOS:
${list}

Reglas:
- Un criterio está cubierto solo si algún escenario lo valida de forma explícita (no basta con declararlo).
- Los escenarios de regresión (los que nacen del código y no de un criterio) se revisan aparte y no aparecen aquí: no pidas retirarlos ni los busques.
- Los escenarios se muestran completos (pasos y resultado esperado): no los califiques como truncados.
- Es correcto que un escenario agrupe varias reglas o registros de la misma pantalla o proceso: no lo penalices por eso.
- Señala escenarios duplicados, ambiguos o que no aporten.
- score: 0 a 100 (100 = todos los criterios cubiertos, sin duplicados ni ambigüedades).
- uncovered: IDs de criterios sin cobertura real (por ejemplo "CA-03").
- issues: fallas concretas y accionables (qué criterio o escenario falla y por qué), no impresiones generales.
- duplicates: pares de escenarios que validan lo mismo; "drop" es el número del que sobra y "keep" el que se conserva (números de la lista de arriba). Vacío si no hay.
- weak: escenarios que hay que reescribir (número de la lista de arriba y motivo): resultado esperado contradictorio con el escenario, ambiguo o no determinista (por ejemplo "A o B"), que no verifica lo que exige su criterio, o que cubre solo parte de las opciones que el criterio enumera, con un resultado esperado no observable ("se ejecuta la acción", "se muestra correctamente"), o con acciones dentro de las precondiciones. No incluyas aquí duplicados ni criterios sin cubrir. Vacío si no hay.

Devuelve exclusivamente: {"score": 0, "uncovered": ["CA-01"], "issues": ["texto breve"], "duplicates": [{"drop": 3, "keep": 1}], "weak": [{"n": 2, "reason": "texto breve"}]}`;
}

export interface JudgeWeakScenario { n: number; reason: string; }

export function parseJudgeResponse(raw: string): Omit<AgentJudgeResult, 'repaired'> & { duplicates: { drop: number; keep: number }[]; weak: JudgeWeakScenario[] } {
  const text = String(raw || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('El juez no devolvió JSON.');
  const parsed = JSON.parse(text.slice(start, end + 1));
  const score = Math.max(0, Math.min(100, Math.round(Number(parsed?.score))));
  if (!Number.isFinite(score)) throw new Error('El juez devolvió un puntaje inválido.');
  const uncovered = Array.isArray(parsed?.uncovered) ? parsed.uncovered.map((x: unknown) => String(x).trim()).filter(Boolean) : [];
  const issues = Array.isArray(parsed?.issues) ? parsed.issues.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 10) : [];
  const duplicates = (Array.isArray(parsed?.duplicates) ? parsed.duplicates : [])
    .map((d: any) => ({ drop: Number(d?.drop), keep: Number(d?.keep) }))
    .filter((d: { drop: number; keep: number }) => Number.isInteger(d.drop) && Number.isInteger(d.keep) && d.drop !== d.keep && d.drop > 0 && d.keep > 0);
  const seen = new Set<number>();
  const weak = (Array.isArray(parsed?.weak) ? parsed.weak : [])
    .map((w: any) => ({ n: Number(w?.n ?? w?.numero ?? w?.id), reason: String(w?.reason ?? w?.motivo ?? '').trim() }))
    .filter((w: JudgeWeakScenario) => Number.isInteger(w.n) && w.n > 0 && !seen.has(w.n) && !!seen.add(w.n));
  return { score, uncovered, issues, duplicates, weak };
}

/**
 * Escenarios débiles que se pueden reescribir: existen en la lista que vio el juez y no se van a
 * descartar como duplicados. Devuelve el id del escenario y el motivo del juez.
 */
export function weakScenarioTargets(
  weak: readonly JudgeWeakScenario[],
  scenarios: readonly AgentScenario[],
  dropIds: readonly string[] = [],
): { id: string; n: number; reason: string }[] {
  return weak
    .map((w) => ({ w, s: scenarios[w.n - 1] }))
    .filter(({ s }) => !!s && !dropIds.includes(s.id))
    .map(({ w, s }) => ({ id: s!.id, n: w.n, reason: w.reason || 'Reescribir para que sea verificable.' }));
}

export const REWRITE_SYSTEM_PROMPT = `Eres un QA Lead que corrige escenarios de prueba. Respondes solo JSON válido en español.`;

/** Pide reescribir SOLO los escenarios débiles, en su lugar, sin agregar ni quitar escenarios. */
export function buildRewritePrompt(
  hu: AgentHu, criteria: string, targets: readonly { n: number; reason: string }[], scenarios: readonly AgentScenario[],
): string {
  const others = scenarios.map((s, i) => `${i + 1}. ${s.title} [cubre: ${s.coveredCriteria.join(', ') || 'sin declarar'}]`).join('\n');
  const toFix = targets.map((t) => {
    const s = scenarios[t.n - 1];
    return `Escenario ${t.n} [cubre: ${s.coveredCriteria.join(', ') || 'sin declarar'}${s.tipo ? ` · ${s.tipo}` : ''}]
Título: ${s.title}
Precondiciones: ${s.preconditions}
Pasos:
${s.steps.map((st) => `  ${st.numero_paso}. ${st.accion}`).join('\n')}
Resultado esperado:
${s.expectedResults}
Problema señalado por el revisor: ${t.reason}`;
  }).join('\n\n');
  return `Corrige solo los escenarios señalados de esta matriz de pruebas.

HU ${hu.id}: ${hu.title}
${hu.description.slice(0, 3000)}

CRITERIOS DE ACEPTACIÓN:
${criteria.slice(0, 5000)}

MATRIZ ACTUAL (referencia, no la repitas):
${others}

ESCENARIOS A CORREGIR:
${toFix}

Reglas:
- Reescribe cada escenario señalado para resolver el problema indicado; no agregues ni quites escenarios.
- Conserva el mismo criterio que cubre y el mismo tipo (si era positivo sigue positivo; si era negativo sigue negativo).
- El resultado esperado debe ser concreto, determinista y coherente con el escenario (por ejemplo, un archivo rechazado muestra el mensaje exacto del criterio y no genera el cambio).
- Si el criterio enumera opciones (pantallas, tipos, productos), el escenario las recorre todas.
- Usa datos de prueba explícitos (registros A, B, C… en preconditions) y respeta estas definiciones:
${CASE_FIELD_RULES}
- No repitas lo que ya valida otro escenario de la matriz.

Devuelve exclusivamente: {"scenarios": [{"n": 2, "title": "…", "preconditions": "…", "steps": ["…"], "expectedResults": "resultado observable breve", "coveredCriteria": ["CA-01"]}]}`;
}

/** Tope de salida para reescribir N escenarios (cada uno con pasos y resultado por paso). */
export function rewriteMaxTokens(count: number): number {
  return Math.min(8000, 900 * Math.max(1, count) + 600);
}

/**
 * Lista de escenarios de la respuesta de reescritura. Si el JSON llegó cortado (tope de tokens),
 * rescata los objetos que sí llegaron completos.
 */
export function parseRewriteList(raw: string): any[] {
  const text = String(raw || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed?.scenarios)) return parsed.scenarios;
    } catch { /* cortado: se rescata abajo */ }
  }
  const arr = text.indexOf('[', text.indexOf('"scenarios"') >= 0 ? text.indexOf('"scenarios"') : 0);
  if (arr < 0) return [];
  const found: any[] = [];
  let depth = 0; let from = -1; let inStr = false; let esc = false;
  for (let i = arr + 1; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') { if (depth === 0) from = i; depth++; }
    else if (c === '}') {
      depth--;
      if (depth === 0 && from >= 0) {
        try { found.push(JSON.parse(text.slice(from, i + 1))); } catch { /* objeto inválido */ }
        from = -1;
      }
    } else if (c === ']' && depth === 0) break;
  }
  return found;
}

/**
 * Aplica la reescritura: reemplaza en su lugar solo los escenarios señalados (mismo id y decisión).
 * Si la IA no devuelve criterio, se conserva el original. Devuelve la lista nueva y cuántos cambió.
 */
export function applyRewrites(
  raw: string, targets: readonly { id: string; n: number }[], scenarios: readonly AgentScenario[],
): { scenarios: AgentScenario[]; fixed: number } {
  const list = parseRewriteList(raw);
  const byId = new Map<string, any>();
  targets.forEach((t) => {
    const hit = list.find((x) => Number(x?.n) === t.n);
    if (hit) byId.set(t.id, hit);
  });
  let fixed = 0;
  const next = scenarios.map((s, i) => {
    const hit = byId.get(s.id);
    if (!hit) return s;
    const fresh = toAgentScenario(hit, i);
    if (!fresh.steps.length || !fresh.expectedResults) return s;
    fixed++;
    return {
      ...s,
      title: fresh.title || s.title,
      preconditions: fresh.preconditions || s.preconditions,
      steps: fresh.steps,
      expectedResults: fresh.expectedResults,
      coveredCriteria: fresh.coveredCriteria.length ? fresh.coveredCriteria : s.coveredCriteria,
      ...(s.tipo || fresh.tipo ? { tipo: s.tipo || fresh.tipo } : {}),
    };
  });
  return { scenarios: next, fixed };
}

/**
 * Duplicados que se pueden descartar sin perder cobertura: el escenario que sobra solo cubre
 * criterios que el que se conserva ya cubre. `scenarios` es la lista que vio el juez (misma numeración).
 */
export function safeDuplicateIds(
  duplicates: readonly { drop: number; keep: number }[],
  scenarios: readonly AgentScenario[],
): string[] {
  const dropped = new Set<string>();
  duplicates.forEach(({ drop, keep }) => {
    const d = scenarios[drop - 1];
    const k = scenarios[keep - 1];
    if (!d || !k || dropped.has(k.id) || dropped.has(d.id)) return;
    if (d.coveredCriteria.every((id) => k.coveredCriteria.includes(id))) dropped.add(d.id);
  });
  return Array.from(dropped);
}

/** Petición de corrección: solo lo débil, con las fallas del juez, sin inflar la matriz. */
export function buildRepairFeedback(issues: readonly string[]): string {
  const feedback = issues.length ? ` Fallas detectadas por el revisor: ${issues.slice(0, 6).join(' | ')}.` : '';
  return `${feedback} Genera solo lo necesario: como máximo un escenario positivo y uno negativo por criterio faltante, solo si aplica, sin repetir los existentes.`;
}

// ---------------------------------------------------------------------------
// Riesgos
// ---------------------------------------------------------------------------

const IMPACT_LABELS: Record<number, string> = { 1: 'Ninguno', 2: 'Bajo', 3: 'Moderado', 4: 'Alto', 5: 'Crítico' };
const PROBABILITY_LABELS: Record<number, string> = { 25: 'Poca posibilidad', 50: 'Puede ocurrir', 75: 'Gran posibilidad', 100: 'Ya ocurrió' };

export function impactLabel(level: number): string {
  return IMPACT_LABELS[level] || String(level);
}

export function probabilityLabel(level: number): string {
  return PROBABILITY_LABELS[level] || `${level}%`;
}

/** Clasificación del riesgo (impacto x probabilidad) en el mismo lenguaje del gestor. */
export function riskClassification(risk: AgentRisk): string {
  const score = (Number(risk.impactLevel) || 0) * (Number(risk.probabilityLevel) || 0) / 100;
  if (score >= 3) return 'Alto';
  if (score >= 1.5) return 'Medio';
  return 'Bajo';
}

export function toAgentRisk(raw: any): AgentRisk {
  const list = (v: unknown) => Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  const risk: AgentRisk = {
    probabilidadDe: toText(raw?.probabilidadDe),
    puedeOcurrir: toText(raw?.puedeOcurrir),
    loQuePodriaOcasionar: toText(raw?.loQuePodriaOcasionar),
    impactLevel: Number(raw?.impactLevel) || 3,
    probabilityLevel: Number(raw?.probabilityLevel) || 50,
    positiveScenarios: list(raw?.positiveScenarios),
    alternateScenarios: list(raw?.alternateScenarios),
  };
  if (!risk.probabilidadDe) throw new Error('La IA no devolvió un riesgo válido.');
  return risk;
}

/** Texto del riesgo como lo pide la plantilla del banco. */
export function riskSentence(risk: AgentRisk): string {
  return `Probabilidad de ${risk.probabilidadDe.replace(/^probabilidad de\s*/i, '')}, que puede ocurrir por ${risk.puedeOcurrir.replace(/^(puede ocurrir|que puede ocurrir)( por)?\s*/i, '')}, lo que podría ocasionar ${risk.loQuePodriaOcasionar.replace(/^lo que podr[ií]a ocasionar\s*/i, '')}`;
}

// ---------------------------------------------------------------------------
// HTML del plan (mismo formato que "Previsualizar plan" + riesgos)
// ---------------------------------------------------------------------------

const CELL = 'border:1px solid #000;padding:6px 10px;';

function paragraph(text: string, fallback: string): string {
  const value = String(text || '').trim();
  if (!value) return `<p>${escapeHtml(fallback)}</p>\n`;
  return value.split(/\n{2,}/).map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`).join('\n') + '\n';
}

export function buildTeamTableHtml(content: string): string {
  const rows = String(content || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!rows.length) return '<p>No especificado</p>\n';
  const body = rows.map((line) => {
    const idx = line.lastIndexOf(':');
    const role = idx > 0 ? line.slice(0, idx).trim() : line;
    const name = idx > 0 ? line.slice(idx + 1).trim() : '';
    return `<tr><td style="${CELL}">${escapeHtml(role)}</td><td style="${CELL}">${escapeHtml(name)}</td></tr>`;
  }).join('');
  return `<table style="border-collapse:collapse;width:100%;"><thead><tr><th style="${CELL}text-align:left;">Rol</th><th style="${CELL}text-align:left;">Nombre</th></tr></thead><tbody>${body}</tbody></table>\n`;
}

/** Mismas columnas que la pestaña "Riesgos Para la Estrategia de Pruebas" de Azure. */
export function buildRisksTableHtml(risks: readonly AgentRisk[]): string {
  if (!risks.length) return '<p>No se identificaron riesgos.</p>\n';
  const header = ['Descripción Riesgo', 'Clasificación Riesgo', 'Escenarios Positivos', 'Escenarios Alternos']
    .map((h) => `<th style="${CELL}text-align:left;">${h}</th>`).join('');
  const list = (items: string[]) => items.length ? `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : '—';
  const body = risks.map((risk) => `<tr>`
    + `<td style="${CELL}">${escapeHtml(riskSentence(risk))}</td>`
    + `<td style="${CELL}">${escapeHtml(riskClassification(risk))} (impacto ${escapeHtml(impactLabel(risk.impactLevel).toLowerCase())}, ${escapeHtml(probabilityLabel(risk.probabilityLevel).toLowerCase())})</td>`
    + `<td style="${CELL}">${list(risk.positiveScenarios)}</td>`
    + `<td style="${CELL}">${list(risk.alternateScenarios)}</td>`
    + `</tr>`).join('');
  return `<table style="border-collapse:collapse;width:100%;"><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>\n`;
}

/** Texto listo para pegar en "Añadir" de la extensión de riesgos (un bloque por riesgo). */
export function risksClipboardText(risks: readonly AgentRisk[]): string {
  return risks.map((risk, i) => [
    `Riesgo ${i + 1}`,
    `Descripción Riesgo: ${riskSentence(risk)}`,
    `Clasificación Riesgo: ${riskClassification(risk)}`,
    `Escenarios Positivos:\n${risk.positiveScenarios.map((x) => `- ${x}`).join('\n') || '-'}`,
    `Escenarios Alternos:\n${risk.alternateScenarios.map((x) => `- ${x}`).join('\n') || '-'}`,
  ].join('\n')).join('\n\n');
}

/**
 * Descripción del plan para Azure (System.Description). Sin el <h1> del título:
 * el work item ya lo muestra. data-azure-hu lo convierte el backend en mención #ID.
 */
export function buildPlanDescriptionHtml(context: AgentRunContext): string {
  const hu = context.hu;
  const sections: AgentSections = context.sections || {
    planTitle: '', repositoryLink: '', teamContent: '', outOfScope: '', strategy: '', limitations: '', assumptions: '',
  };
  if (!hu) throw new Error('Falta la HU para armar el plan.');
  const scenarios = approvedScenarios(context.scenarios);

  let html = `<p><strong>Repositorio:</strong> ${escapeHtml(sections.repositoryLink || 'No especificado')}</p>\n`;
  html += `<h2>1. ALCANCE</h2>\n`;
  html += `<p><strong>HU <span data-azure-hu="${escapeHtml(hu.id)}">${escapeHtml(hu.id)}</span></strong></p>\n`;
  html += paragraph(context.scope || '', 'No se generó alcance para esta HU.');
  html += `<h2>2. Fuera de Alcance</h2>\n${paragraph(sections.outOfScope, 'No especificado')}`;
  html += `<h2>3. Estrategia</h2>\n${paragraph(sections.strategy, 'No especificada')}`;
  html += `<h2>4. Casos de Prueba</h2>\n`;
  html += `<h3><span data-azure-hu="${escapeHtml(hu.id)}">ID ${escapeHtml(hu.id)}: ${escapeHtml(hu.title)}</span></h3>\n`;
  html += scenarios.length
    ? `<ul>\n${scenarios.map((s) => `<li>${escapeHtml(s.title)}</li>`).join('\n')}\n</ul>\n`
    : '<p>No hay casos de prueba para esta HU.</p>\n';
  html += `<h2>5. Limitaciones</h2>\n${paragraph(sections.limitations, 'No especificadas')}`;
  html += `<h2>6. Supuestos</h2>\n${paragraph(sections.assumptions, 'No especificados')}`;
  html += `<h2>7. Equipo de trabajo</h2>\n${buildTeamTableHtml(sections.teamContent)}`;
  // Los riesgos NO van en el documento: se crean en el plugin de Riesgos del plan.
  return html;
}

/** Texto plano (sin etiquetas ni espacios repetidos) para comparar lo publicado con lo leído. */
export function normalizeHtmlText(html: string): string {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Resultado de la verificación: qué no quedó como se publicó. */
export function verifyPublishedPlan(
  expected: { title: string; scenarioTitles: string[]; fields: Record<string, string> },
  actualFields: Record<string, unknown>,
): string[] {
  const problems: string[] = [];
  if (String(actualFields['System.Title'] || '').trim() !== expected.title.trim()) {
    problems.push('El título del plan no coincide.');
  }
  const description = normalizeHtmlText(String(actualFields['System.Description'] || ''));
  const missing = expected.scenarioTitles.filter((t) => !description.includes(normalizeHtmlText(escapeHtml(t))));
  if (missing.length) problems.push(`Faltan ${missing.length} escenario(s) en la descripción.`);
  Object.entries(expected.fields).forEach(([ref, value]) => {
    if (String(actualFields[ref] ?? '').trim() !== String(value).trim()) problems.push(`El campo ${ref} no quedó con "${value}".`);
  });
  return problems;
}

/** Convierte la URL de API de un work item en el enlace que abre la persona en Azure DevOps. */
export function workItemHtmlUrl(apiUrl: string | null | undefined): string {
  const url = String(apiUrl || '').trim();
  if (!/^https:\/\/dev\.azure\.com\//i.test(url)) return '';
  return url.replace(/\/_apis\/wit\/workItems\/(\d+).*$/i, '/_workitems/edit/$1');
}

// ---------------------------------------------------------------------------
// Matriz de Riesgos (pestaña Riesgos del plan en Azure)
// ---------------------------------------------------------------------------

export interface RiskMatrixScenarioPayload { uid: string; description: string; type_of_scenario: string; }

/** Cuerpo que espera la Matriz de Riesgos, igual al que envía la extensión de Azure. */
export interface RiskMatrixPayload {
  id_riesgo: string;
  fecha_identificacion_riesgo: string;
  nombre_responsable: string;
  descripcion: string;
  escenarios_positivos_unidos: string;
  escenarios_negativos_unidos: string;
  codigo_aplicacion: string;
  repository_name: string;
  id_testplan: string;
  escenarios_positivos: RiskMatrixScenarioPayload[];
  escenarios_negativos: RiskMatrixScenarioPayload[];
  clasificacion_riesgo: string;
  repository_table: string;
}

/** Faltantes de la configuración de la Matriz de Riesgos (vacío = lista para usar). */
export function riskMatrixMissing(config: RiskMatrixConfig): string[] {
  const missing: string[] = [];
  if (!config.appCode.trim()) missing.push('código de aplicación');
  if (!config.responsible.trim()) missing.push('responsable');
  return missing;
}

/** Arma un cuerpo por riesgo. `now` y `uid` se inyectan para poder probarlo. */
export function buildRiskMatrixPayloads(
  risks: readonly AgentRisk[],
  planId: string,
  config: RiskMatrixConfig,
  now: Date = new Date(),
  uid: () => string = () => globalThis.crypto.randomUUID(),
): RiskMatrixPayload[] {
  const date = `${now.getDate()}/${now.getMonth() + 1}/${now.getFullYear()}`;
  const scenarios = (list: readonly string[]) => list.filter((d) => String(d || '').trim())
    .map((description) => ({ uid: uid(), description: description.trim(), type_of_scenario: 'Manual' }));
  return risks.map((risk, i) => {
    const positives = scenarios(risk.positiveScenarios || []);
    const negatives = scenarios(risk.alternateScenarios || []);
    return {
      id_riesgo: String(now.getTime() + i),
      fecha_identificacion_riesgo: date,
      nombre_responsable: config.responsible.trim(),
      descripcion: riskSentence(risk),
      escenarios_positivos_unidos: positives.map((s) => s.description).join(' // '),
      escenarios_negativos_unidos: negatives.map((s) => s.description).join(' // '),
      codigo_aplicacion: config.appCode.trim(),
      repository_name: (config.repositoryName || config.appCode).trim(),
      id_testplan: planId,
      escenarios_positivos: positives,
      escenarios_negativos: negatives,
      clasificacion_riesgo: riskClassification(risk),
      repository_table: config.repositoryTable.trim(),
    };
  });
}
