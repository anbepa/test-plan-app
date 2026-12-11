import { coverageLine } from './agent-plan';
import { AGENT_STEPS, AgentRun, AgentStepKey, AgentStepState, AgentStepStatus } from './agent-mode.model';

/**
 * Informe de una evaluación por lote: se arma solo con lo que ya guarda cada corrida
 * (pasos, contexto y la línea "Tokens:" del registro). Sin red ni dependencias de Angular.
 * No incluye claves ni tokens de acceso: solo métricas y mensajes de error ya recortados.
 */

export interface BatchStepReport {
  key: AgentStepKey;
  label: string;
  status: AgentStepStatus;
  models: string[];
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  durationMs: number;
  error: string | null;
}

export interface BatchHuReport {
  huId: string;
  title: string;
  status: string;
  runId: string | null;
  steps: BatchStepReport[];
  judgeRounds: number[];
  criteriaTotal: number;
  uncovered: string[];
  /** Fallas que dejó anotadas el juez (última evaluación). */
  judgeIssues?: string[];
  /** Escenarios que no cubren ningún criterio de la HU. */
  outOfScope?: string[];
  /** Dudas para el funcional detectadas al interpretar los criterios. */
  doubts?: string[];
  /** Escenarios reescritos por el bucle del juez. */
  rewritten?: number;
  /** Positivos/negativos por criterio, contados en código. */
  coverage?: string;
  scenarios: number;
  risks: number;
  risksCreated: number;
  durationMs: number;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  error: string | null;
}

export interface BatchReport {
  planId: string;
  startedAt: string;
  items: BatchHuReport[];
}

const TOKENS_RE = /Tokens: (\d+) llamada\(s\) · entrada (\d+)(?: \((\d+) en caché\))? · salida (\d+)/;
const MODEL_RE = /· modelo ([^\[]+?)(?: \[.*)?$/;

/** Quita de un mensaje cualquier cosa que parezca una credencial y lo recorta. */
export function scrubText(text: string | null | undefined, max = 220): string {
  const clean = String(text || '')
    .replace(/\b(?:ghp|gho|ghu|ghs|github_pat|sb_secret|sb_publishable|sk|eyJ)[A-Za-z0-9_\-.]{12,}/g, '[oculto]')
    .replace(/(bearer|token|apikey|api[-_]key|authorization)(["':=\s]+)[^\s"',;]{8,}/gi, '$1$2[oculto]')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

function parseStepUsage(step: AgentStepState): Pick<BatchStepReport, 'models' | 'calls' | 'promptTokens' | 'completionTokens' | 'cachedTokens'> {
  const out = { models: [] as string[], calls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
  for (const line of step.log || []) {
    const m = TOKENS_RE.exec(line);
    if (!m) continue;
    out.calls += Number(m[1]);
    out.promptTokens += Number(m[2]);
    out.cachedTokens += Number(m[3] || 0);
    out.completionTokens += Number(m[4]);
    const model = MODEL_RE.exec(line);
    if (model) model[1].split(',').map((s) => s.trim()).filter(Boolean).forEach((s) => { if (!out.models.includes(s)) out.models.push(s); });
  }
  return out;
}

function durationOf(step: Pick<AgentStepState, 'startedAt' | 'finishedAt'>): number {
  const a = Date.parse(step.startedAt || '');
  const b = Date.parse(step.finishedAt || '');
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : 0;
}

export function buildHuReport(huId: string, run: AgentRun | null, fallbackError: string | null = null): BatchHuReport {
  const empty: BatchHuReport = {
    huId, title: '', status: 'sin iniciar', runId: null, steps: [], judgeRounds: [], criteriaTotal: 0, uncovered: [],
    scenarios: 0, risks: 0, risksCreated: 0, durationMs: 0, calls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0,
    error: fallbackError ? scrubText(fallbackError) : null,
  };
  if (!run) return empty;

  const steps: BatchStepReport[] = AGENT_STEPS.map((def): BatchStepReport | null => {
    const s = run.steps.find((x) => x.key === def.key);
    if (!s) return null;
    return { key: def.key, label: def.label, status: s.status, ...parseStepUsage(s), durationMs: durationOf(s), error: s.error ? scrubText(s.error) : null };
  }).filter((s): s is BatchStepReport => s !== null && s.status !== 'pending');

  const ctx = run.context || {};
  const sum = (f: (s: BatchStepReport) => number) => steps.reduce((t, s) => t + f(s), 0);
  const failed = steps.find((s) => s.status === 'failed');
  return {
    ...empty,
    title: scrubText(run.huTitle || ctx.hu?.title, 80),
    status: run.status,
    runId: run.id,
    steps,
    judgeRounds: (ctx.judge?.rounds || []).map((r) => r.score),
    criteriaTotal: new Set((ctx.criteria || '').match(/\bCA-?\d+\b/gi) || []).size,
    uncovered: ctx.judge?.uncovered || [],
    judgeIssues: (ctx.judge?.issues || []).map((i) => scrubText(i, 220)),
    outOfScope: (ctx.judge?.outOfScope || []).map((i) => scrubText(i, 160)),
    doubts: (ctx.criteriaDoubts || []).map((d) => scrubText(`${d.id}: ${d.question}`, 200)),
    rewritten: (ctx.judge?.rounds || []).reduce((t, r) => t + (r.fixed || 0), 0),
    coverage: ctx.judge?.coverage?.length ? coverageLine(ctx.judge.coverage) : '',
    scenarios: (ctx.scenarios || []).filter((s) => s.decision !== 'rejected').length,
    risks: ctx.risks?.length || 0,
    risksCreated: ctx.riskSync?.created || 0,
    durationMs: sum((s) => s.durationMs),
    calls: sum((s) => s.calls),
    promptTokens: sum((s) => s.promptTokens),
    completionTokens: sum((s) => s.completionTokens),
    cachedTokens: sum((s) => s.cachedTokens),
    error: (run.error || failed?.error || fallbackError) ? scrubText(run.error || failed?.error || fallbackError) : null,
  };
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

function k(n: number): string {
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function batchTotals(items: BatchHuReport[]) {
  const t = { hus: items.length, completed: 0, failed: 0, review: 0, durationMs: 0, calls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, scenarios: 0, risks: 0 };
  for (const i of items) {
    if (i.status === 'completed') t.completed++;
    if (i.status === 'failed') t.failed++;
    if (i.status === 'waiting_approval') t.review++;
    t.durationMs += i.durationMs; t.calls += i.calls; t.promptTokens += i.promptTokens;
    t.completionTokens += i.completionTokens; t.cachedTokens += i.cachedTokens; t.scenarios += i.scenarios; t.risks += i.risks;
  }
  return t;
}

/** Markdown compacto para pegar en un chat. */
export function batchReportMarkdown(report: BatchReport): string {
  const t = batchTotals(report.items);
  const lines: string[] = [
    `# Evaluación del agente · ${t.hus} HU · plan ${report.planId}`,
    `${report.startedAt.slice(0, 16).replace('T', ' ')} UTC · ✅ ${t.completed} completadas · ⚠️ ${t.review} requieren revisión · ❌ ${t.failed} con error · ${t.hus - t.completed - t.failed - t.review} sin terminar`,
    `**Totales:** ${formatDuration(t.durationMs)} · ${t.calls} llamadas · entrada ${k(t.promptTokens)} (caché ${k(t.cachedTokens)}) · salida ${k(t.completionTokens)} · ${t.scenarios} escenarios · ${t.risks} riesgos`,
  ];
  for (const hu of report.items) {
    const review = hu.status === 'waiting_approval';
    lines.push('', `## HU ${hu.huId}${hu.title ? ' · ' + hu.title : ''} — ${review ? '⚠️ requiere revisión (no publicado)' : hu.status}`);
    const judge = hu.judgeRounds.length
      ? `juez ${hu.judgeRounds.join('→')} (${Math.max(hu.judgeRounds.length - 1, 0)} vuelta(s)${hu.rewritten ? `, ${hu.rewritten} escenario(s) reescrito(s)` : ''})`
      : 'juez —';
    const cov = hu.criteriaTotal ? `${hu.criteriaTotal - hu.uncovered.length}/${hu.criteriaTotal} criterios cubiertos` : 'criterios —';
    lines.push(`${judge} · ${cov}${hu.uncovered.length ? ' · SIN CUBRIR: ' + hu.uncovered.join(', ') : ''}`);
    if (hu.coverage) lines.push(`Por criterio (+positivos/−negativos): ${hu.coverage}`);
    lines.push(`${hu.scenarios} escenarios · ${hu.risks} riesgos (${hu.risksCreated} creados en plugin) · ${formatDuration(hu.durationMs)} · ${hu.calls} llamadas · in ${k(hu.promptTokens)} / out ${k(hu.completionTokens)} / caché ${k(hu.cachedTokens)}`);
    // Compacto: la tabla lleva solo los pasos con IA o con problemas; el resto va en una línea.
    const shown = hu.steps.filter((s) => s.calls > 0 || s.status !== 'done');
    const quiet = hu.steps.filter((s) => !shown.includes(s));
    if (shown.length) {
      lines.push('', '| Paso | Estado | Modelo | Llam. | In | Out | Caché | Tiempo |', '|---|---|---|--:|--:|--:|--:|--:|');
      for (const s of shown) {
        lines.push(`| ${s.label} | ${s.status} | ${s.models.join(', ') || '—'} | ${s.calls || '—'} | ${s.calls ? k(s.promptTokens) : '—'} | ${s.calls ? k(s.completionTokens) : '—'} | ${s.calls ? k(s.cachedTokens) : '—'} | ${formatDuration(s.durationMs)} |`);
      }
    }
    if (quiet.length) lines.push('', `Sin IA, ok: ${quiet.map((s) => `${s.label} ${formatDuration(s.durationMs)}`).join(' · ')}`);
    const errors = [...hu.steps.filter((s) => s.error).map((s) => `${s.label}: ${s.error}`)];
    if (hu.error && !errors.some((e) => e.endsWith(hu.error as string))) errors.push(hu.error);
    if (errors.length) lines.push('', ...errors.map((e) => `⚠️ ${e}`));
    if (hu.doubts?.length) lines.push('', 'Dudas para el funcional:', ...hu.doubts.map((d) => `- ${d}`));
    if (hu.outOfScope?.length) lines.push('', 'Escenarios fuera de los criterios de la HU:', ...hu.outOfScope.map((i) => `- ${i}`));
    if (review && hu.judgeIssues?.length) lines.push('', 'Fallas que dejó el juez:', ...hu.judgeIssues.map((i) => `- ${i}`));
  }
  return lines.join('\n');
}
