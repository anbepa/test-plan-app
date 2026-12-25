import { HUData, PlanExecution, TestRun } from '@domain/models/hu-data.model';

/** Formatos que se generan en el navegador. */
export type OfficeFormat = 'word' | 'pdf' | 'excel';
export type EvidenceFormat = OfficeFormat | 'serenity';
/** Qué se carga a Azure: un formato suelto o un paquete con varios. */
export type UploadTarget = EvidenceFormat | 'bundle';

/** De dónde salen los documentos. */
export interface EvidenceSource {
  execution: PlanExecution;
  hu: HUData | null;
}

export const OFFICE_FORMATS: { id: OfficeFormat; name: string; ext: string; content: string }[] = [
  { id: 'word', name: 'Word', ext: '.docx', content: 'Documento de evidencias' },
  { id: 'pdf', name: 'PDF', ext: '.pdf', content: 'Documento de evidencias' },
  { id: 'excel', name: 'Excel', ext: '.xlsx', content: 'Matriz de casos y resultados' },
];

/**
 * Título, nombre por defecto y extensión de cada carga. Word, PDF y Excel se adjuntan en su formato;
 * solo Serenity va en .zip. El paquete no lleva extensión: cada archivo agrega la suya.
 */
export const UPLOAD_TARGETS: Record<UploadTarget, { label: string; prefix: string; ext: string }> = {
  word: { label: 'Word', prefix: 'Evidencia_Word', ext: '.docx' },
  pdf: { label: 'PDF', prefix: 'Evidencia_PDF', ext: '.pdf' },
  excel: { label: 'Excel', prefix: 'Evidencia_Excel', ext: '.xlsx' },
  serenity: { label: 'reporte Serenity', prefix: 'Reporte_Serenity', ext: '.zip' },
  bundle: { label: 'varios formatos', prefix: 'Evidencia', ext: '' },
};

const cleanName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '_');

/** Nombre sin extensión: cada archivo agrega la suya aunque el usuario haya escrito una. */
export function baseFileName(name: string): string {
  const base = name
    .trim()
    .replace(/\.(zip|docx|pdf|xlsx)$/i, '')
    .trim();
  return cleanName(base || 'Evidencia');
}

export function zipFileName(name: string): string {
  const clean = cleanName(name.trim() || 'Reporte_Serenity.zip');
  return /\.zip$/i.test(clean) ? clean : `${clean}.zip`;
}

/** Corrida con la que se identifica la ejecución al generar sus reportes. */
export function runOf(execution: PlanExecution): TestRun {
  return {
    id: execution.id,
    executionId: execution.id,
    name: execution.huTitle || 'Reporte',
    huId: execution.huId || '',
    huTitle: execution.huTitle || '',
    testPlanId: '',
    testPlanTitle: '',
    status: 'In Progress',
    notes: '',
    tags: [],
    milestone: '',
    selectedTestCaseIds: [],
    includeAllTestCases: true,
    totalTestCases: 0,
    completedTestCases: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}
