/** Lectura de logs de Azure: líneas importantes y resumen con tope de tamaño. */
import { type DevopsEnv } from './_devops';

const MAX_LOG_LINES = 150;
export const MAX_FAILED_STEPS = 4;

// ─── Análisis de logs ───────────────────────────────────────────────────────

/** Líneas que suelen traer la causa real (Gradle, Maven, JUnit/Serenity, npm, scripts, Azure). */
const STRONG_LOG =
  /##\[error\]|FAILURE:|What went wrong|BUILD FAILED|Execution failed for task|> Task \S+ FAILED|\d+ tests? completed, \d+ failed|There were failing tests|Tests run: \d+, Failures: [1-9]|Tests run: \d+, Failures: \d+, Errors: [1-9]|Caused by:|Could not resolve|Could not find|Compilation failed|npm ERR!|exited with code [1-9]|exit code [1-9]|Process completed with exit code [1-9]/i;
const WEAK_LOG =
  /\bFAILED\b|\b\w*(Exception|Error)\b:|\bERROR\b|AssertionError|expected:? .* but (was|got)|\bTimeout(Exception)?\b|Connection refused|Unauthorized|\b40[134]\b|\b50[023]\b/;
const TIMESTAMP = /^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z\s?/;
const HIGHLIGHT_MAX_LINES = 180;
const HIGHLIGHT_MAX_CHARS = 12_000;

/** Quita la marca de tiempo de Azure al inicio de cada línea (ahorra espacio). */
export function logLines(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(TIMESTAMP, ''));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

/**
 * Busca en TODO el log las líneas de error (con contexto) en vez de quedarse con el final:
 * en Gradle/Maven la causa ("What went wrong", "> Task :test FAILED", "N tests completed, M failed")
 * suele estar lejos del final. Prioriza las señales fuertes; devuelve "" si no hay nada.
 */
export function logHighlights(lines: string[], pattern?: RegExp): string {
  const ranges: { from: number; to: number; strong: boolean }[] = [];
  lines.forEach((line, i) => {
    const strong = pattern ? pattern.test(line) : STRONG_LOG.test(line);
    if (!strong && (pattern || !WEAK_LOG.test(line))) return;
    const wide = /What went wrong|FAILURE:|Caused by:|failing tests|tests? completed/i.test(line);
    ranges.push({ from: Math.max(0, i - 2), to: Math.min(lines.length - 1, i + (wide ? 8 : 3)), strong });
  });
  if (!ranges.length) return '';
  // Primero las fuertes, luego las débiles, hasta el tope; después se ordenan por línea y se unen.
  const picked: typeof ranges = [];
  let budget = HIGHLIGHT_MAX_LINES;
  for (const r of [...ranges.filter((x) => x.strong), ...ranges.filter((x) => !x.strong)]) {
    if (budget <= 0) break;
    const size = r.to - r.from + 1;
    picked.push(size > budget ? { ...r, to: r.from + budget - 1 } : r);
    budget -= size;
  }
  picked.sort((a, b) => a.from - b.from);
  const merged: { from: number; to: number }[] = [];
  for (const r of picked) {
    const last = merged[merged.length - 1];
    if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else merged.push({ from: r.from, to: r.to });
  }
  const out = merged.map((r) =>
    [`— líneas ${r.from + 1}-${r.to + 1} —`, ...lines.slice(r.from, r.to + 1).map((l) => l.slice(0, 400))].join('\n'),
  );
  const text = out.join('\n');
  return text.length > HIGHLIGHT_MAX_CHARS ? `${text.slice(0, HIGHLIGHT_MAX_CHARS)}\n…[recortado]` : text;
}

/** Resumen de un log: errores encontrados en todo el log + el final. */
export function logDigest(text: string): { logTail: string; logHighlights?: string; logLines: number } {
  const lines = logLines(text);
  const highlights = logHighlights(lines);
  return {
    logLines: lines.length,
    logHighlights: highlights || undefined,
    logTail: lines
      .slice(-(highlights ? 60 : MAX_LOG_LINES))
      .join('\n')
      .slice(-12_000),
  };
}

const MAX_LOG_BYTES = 6_000_000;

/** Lo que se muestra en lugar de un log que Azure no entregó. */
export const UNREADABLE_LOG = '(no se pudo leer el log)';
const LOG_TIMEOUT_MS = 20_000;

/** Log completo en texto plano de una tarea de Release (hasta ~6 MB). */
export async function releaseLogText(env: DevopsEnv, url: string): Promise<string> {
  try {
    const full = `${url}${url.includes('?') ? '&' : '?'}api-version=7.1`;
    const response = await env.fetch(full, {
      method: 'GET',
      headers: { Authorization: env.authorization, Accept: 'text/plain' },
      signal: AbortSignal.timeout(LOG_TIMEOUT_MS),
    });
    if (!response.ok || !response.text) return UNREADABLE_LOG;
    const text = await response.text();
    return text.length > MAX_LOG_BYTES ? text.slice(-MAX_LOG_BYTES) : text;
  } catch {
    return UNREADABLE_LOG;
  }
}
