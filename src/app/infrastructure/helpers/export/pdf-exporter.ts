import jsPDF from 'jspdf';
import autoTable, { type UserOptions } from 'jspdf-autotable';
import type { HUData, PlanExecution } from '@domain/models/hu-data.model';
import type { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { forEachScenario, scenarioHeading, stepHeading, stepsToRender, type ProgressFn } from './execution-steps';
import { escapeFilename } from './export-utils';
import { EVIDENCE_COLUMN_WIDTH, evidenceRows } from './pdf-evidence';
import { drawScenarioMatrix, MATRIX_MARGIN, scenarioRows } from './pdf-matrix';

/**
 * Exporta los escenarios de UNA sola HU a PDF (matriz de ejecución), con el mismo formato que la
 * matriz del plan completo (`WordExporterComponent.downloadScenariosPdf()`).
 */
export function exportScenariosToPDF(hu: HUData, planTitle?: string): void {
  if (!hu?.detailedTestCases || hu.detailedTestCases.length === 0) {
    throw new Error('No hay casos de prueba para exportar');
  }

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const contentWidth = doc.internal.pageSize.getWidth() - MATRIX_MARGIN * 2;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  const heading = `Matriz de Ejecución - ${hu.id}${hu.title ? ' - ' + hu.title : ''}`;
  doc.text(heading, MATRIX_MARGIN, MATRIX_MARGIN, { maxWidth: contentWidth });

  if (planTitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text(`Plan de pruebas: ${planTitle}`, MATRIX_MARGIN, MATRIX_MARGIN + 16, { maxWidth: contentWidth });
  }

  drawScenarioMatrix(doc, autoTable, scenarioRows(hu), MATRIX_MARGIN + (planTitle ? 34 : 20));
  doc.save(escapeFilename(`Matriz_Ejecucion_${hu.id}_${Date.now()}.pdf`));
}

const PAGE_SIZE = 1583.75; // Página cuadrada de 55.8 cm
const MARGIN = 72; // 1 pulgada
const STEP_COLUMN_WIDTH = 359.94; // 25% del ancho imprimible
const BLUE: [number, number, number] = [46, 116, 181]; // #2E74B5
const BLACK: [number, number, number] = [0, 0, 0];
const HEAD_STYLES: UserOptions['headStyles'] = {
  fillColor: BLUE,
  textColor: [255, 255, 255],
  fontStyle: 'bold',
  halign: 'center',
};

/**
 * Exporta la ejecución completa a PDF, imitando el diseño de DOCX.
 */
export async function exportExecutionToPDF(
  storageService: ExecutionStorageService,
  execution: PlanExecution,
  hu: HUData | null,
  onProgress?: ProgressFn,
  returnBlob = false,
): Promise<void | Blob> {
  if (!execution || !execution.testCases || execution.testCases.length === 0) {
    throw new Error('No hay casos de prueba para exportar');
  }

  const title = hu?.title || execution.huTitle;
  const doc = new jsPDF({ orientation: 'p', unit: 'pt', format: [PAGE_SIZE, PAGE_SIZE] });
  drawCover(doc, title, execution);

  await forEachScenario(storageService, execution, onProgress, (testCase, index) => {
    doc.addPage();
    const tableY = drawScenarioTitle(doc, scenarioHeading(testCase.title, index));
    drawSteps(doc, testCase, tableY);
    drawExpectedResult(doc, testCase.expectedResults);
  });

  if (returnBlob) return doc.output('blob');
  doc.save(escapeFilename(`Ejecución - ${title}.pdf`));
}

/** Primera página: nombre de la HU y tabla de escenarios (Normas APA). */
function drawCover(doc: jsPDF, title: string, execution: PlanExecution): void {
  const centered = (text: string, size: number, y: number) => {
    doc.setFontSize(size);
    doc.text(text, (PAGE_SIZE - doc.getTextWidth(text)) / 2, y);
  };
  doc.setFont('helvetica', 'bold');
  centered(`Nombre de hu: ${title}`, 24, MARGIN + 50);
  centered('Reporte de Ejecución de Pruebas', 18, MARGIN + 100);

  autoTable(doc, {
    startY: MARGIN + 160,
    margin: { left: MARGIN, right: MARGIN },
    head: [['N°', 'Escenario de Pruebas']],
    body: execution.testCases.map((tc, idx) => [`${idx + 1}`, tc.title || `Escenario ${idx + 1}`]),
    theme: 'grid',
    headStyles: HEAD_STYLES,
    bodyStyles: { textColor: BLACK, font: 'helvetica', fontSize: 11 },
    columnStyles: { 0: { cellWidth: 50, halign: 'center' }, 1: { cellWidth: 'auto' } },
    styles: { lineWidth: 0.5, lineColor: BLACK },
  });
}

/** Título del escenario, en varias líneas si hace falta. Devuelve dónde empieza la tabla. */
function drawScenarioTitle(doc: jsPDF, title: string): number {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(...BLUE);
  const lines: string[] = doc.splitTextToSize(title, PAGE_SIZE - 2 * MARGIN);
  doc.text(lines, MARGIN, MARGIN + 20);
  doc.setTextColor(...BLACK);
  return MARGIN + 20 + lines.length * 22 + 10; // ~22 pt por línea con letra 18
}

/** Tabla "Paso a paso | Evidencias". Un paso ocupa varias filas unidas, para que pueda seguir en otra página. */
function drawSteps(doc: jsPDF, testCase: PlanExecution['testCases'][number], startY: number): void {
  const rows = stepsToRender(testCase).flatMap((step, i) => {
    const evidence = evidenceRows(doc, step);
    return evidence.map((row, part) => ({
      ...row,
      heading: part === 0 ? stepHeading(step, i) : '',
      lineWidth: { top: part === 0 ? 0.5 : 0, bottom: part === evidence.length - 1 ? 0.5 : 0, left: 0.5, right: 0.5 },
    }));
  });

  autoTable(doc, {
    startY,
    margin: { left: MARGIN, right: MARGIN },
    head: [['Paso a paso', 'Evidencias']],
    body: rows.map(({ heading, height, lineWidth }) => {
      const styles = { minCellHeight: height, lineWidth };
      return [
        { content: heading, styles },
        { content: '', styles },
      ];
    }),
    theme: 'grid',
    rowPageBreak: 'avoid',
    headStyles: HEAD_STYLES,
    styles: {
      lineWidth: 0.5,
      lineColor: BLACK,
      textColor: BLACK,
      font: 'helvetica',
      fontSize: 11,
      valign: 'top',
      cellPadding: 8,
    },
    columnStyles: { 0: { cellWidth: STEP_COLUMN_WIDTH }, 1: { cellWidth: EVIDENCE_COLUMN_WIDTH } },
    didDrawCell: ({ section, column, row, cell }) => {
      if (section === 'body' && column.index === 1) rows[row.index]?.draw(doc, cell);
    },
    // Cierra la tabla cuando un paso sigue en la página siguiente.
    didDrawPage: ({ cursor }) => {
      if (!cursor) return;
      doc.setDrawColor(...BLACK);
      doc.setLineWidth(0.5);
      doc.line(MARGIN, cursor.y, MARGIN + STEP_COLUMN_WIDTH + EVIDENCE_COLUMN_WIDTH, cursor.y);
    },
  });
}

/** Resultado esperado, como tabla para que respete el ancho y los saltos de página. */
function drawExpectedResult(doc: jsPDF, expectedResults: string | undefined): void {
  const { finalY } = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable;
  autoTable(doc, {
    startY: finalY + 30,
    margin: { left: MARGIN, right: MARGIN },
    body: [
      [
        { content: 'Resultado Esperado:', styles: { fontStyle: 'bold', cellWidth: 120 } },
        { content: expectedResults || 'N/A', styles: { fontStyle: 'normal' } },
      ],
    ],
    theme: 'plain',
    styles: { fontSize: 11, cellPadding: 5, overflow: 'linebreak' },
  });
}
