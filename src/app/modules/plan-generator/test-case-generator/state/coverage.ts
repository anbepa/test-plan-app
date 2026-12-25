import { CriterionCodeStatus } from '@domain/models/code-agent.model';

/** Un criterio frente al código, según el agente. */
export interface CoverageRow {
  id: string;
  criterion: string;
  status: CriterionCodeStatus;
  /** Detalle partido en texto y `código` para mostrarlo sin las comillas invertidas. */
  detail: { text: string; code: boolean }[];
}

export const COVERAGE_STATUSES: { key: CriterionCodeStatus; label: string; chip: string; css: string }[] = [
  { key: 'IMPLEMENTADO', label: 'Implementados', chip: 'is-ok', css: 'md-status-ok' },
  { key: 'PARCIAL', label: 'Parciales', chip: 'is-partial', css: 'md-status-partial' },
  { key: 'DIFERENTE', label: 'Diferentes', chip: 'is-diff', css: 'md-status-diff' },
  { key: 'SIN EVIDENCIA', label: 'Sin evidencia', chip: 'is-missing', css: 'md-status-none' },
];

const STATUS = COVERAGE_STATUSES.map(({ key }) => key).join('|');
/** `- [CA-01] "criterio" → ESTADO. Detalle: … (Fuentes: …)` */
const ROW = new RegExp(`^\\s*[-*]\\s*\\[(CA-\\d+)\\]\\s*"?(.*?)"?\\s*→\\s*(${STATUS})\\b\\.?\\s*(.*)$`, 'i');

/** Tabla de cobertura que el agente escribe en el contexto técnico. */
export function coverageRows(context: string): CoverageRow[] {
  return context.split('\n').flatMap((line) => {
    const match = line.match(ROW);
    if (!match) return [];
    const [, id, criterion, status, detail] = match;
    return { id, criterion, status: status.toUpperCase() as CriterionCodeStatus, detail: detailParts(detail) };
  });
}

function detailParts(detail: string): CoverageRow['detail'] {
  return detail
    .replace(/^Detalle:\s*/i, '')
    .replace(/\s*\(?\bFuentes?:.*$/i, '')
    .trim()
    .split(/(`[^`]+`)/)
    .filter(Boolean)
    .map((part) => ({ text: part.replace(/^`(.+)`$/, '$1'), code: /^`.+`$/.test(part) }));
}

/** El mismo contexto con otro estado para un criterio. */
export function withCoverageStatus(context: string, id: string, status: CriterionCodeStatus): string {
  return context.replace(new RegExp(`(\\[${id}\\][^\\n]*?→\\s*)(${STATUS})`, 'i'), `$1${status}`);
}
