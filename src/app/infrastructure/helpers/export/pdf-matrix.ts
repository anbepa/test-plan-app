import type jsPDF from 'jspdf';
import type autoTable from 'jspdf-autotable';
import type { HUData } from '@domain/models/hu-data.model';

/** Matriz de escenarios en PDF: la usan la exportación de una HU y la del plan completo. */

export const MATRIX_MARGIN = 44;
const COLUMN_WIDTHS = { id: 80, scenario: 150, preconditions: 170, steps: 190 };
const MIN_EXPECTED_WIDTH = 130;

const oneLine = (value: string | undefined | null): string => (value ?? '').replace(/\s+/g, ' ').trim();

/** Filas de la matriz. `keepStepNumbers` respeta el número guardado de cada paso. */
export function scenarioRows(hu: HUData, keepStepNumbers = true): string[][] {
  return (hu.detailedTestCases ?? []).map((tc, index) => [
    `${hu.id}_CP${index + 1}`,
    oneLine(tc.title) || 'Sin escenario',
    oneLine(tc.preconditions) || 'No especificadas',
    (tc.steps ?? [])
      .map((step, i) => `${(keepStepNumbers ? step.numero_paso : undefined) ?? i + 1}. ${oneLine(step.accion)}`)
      .join(' ') || 'No hay pasos definidos',
    oneLine(tc.expectedResults) || 'No especificados',
  ]);
}

/** Dibuja la tabla. `jspdf-autotable` llega como parámetro porque se carga bajo demanda. */
export function drawScenarioMatrix(doc: jsPDF, table: typeof autoTable, rows: string[][], startY: number): void {
  const { id, scenario, preconditions, steps } = COLUMN_WIDTHS;
  const contentWidth = doc.internal.pageSize.getWidth() - MATRIX_MARGIN * 2;
  const expected = Math.max(contentWidth - (id + scenario + preconditions + steps), MIN_EXPECTED_WIDTH);

  table(doc, {
    startY,
    margin: { top: MATRIX_MARGIN, right: MATRIX_MARGIN, bottom: MATRIX_MARGIN, left: MATRIX_MARGIN },
    head: [['ID Caso', 'Escenario', 'Precondiciones', 'Pasos', 'Resultado Esperado']],
    body: rows,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 10,
      cellPadding: 6,
      overflow: 'linebreak',
      valign: 'top',
      textColor: [17, 24, 39],
      lineColor: [120, 120, 120],
      lineWidth: 0.5,
    },
    headStyles: { fillColor: [235, 235, 235], textColor: [17, 24, 39], fontStyle: 'bold', halign: 'center' },
    columnStyles: {
      0: { cellWidth: id, halign: 'center', fontStyle: 'bold' },
      1: { cellWidth: scenario },
      2: { cellWidth: preconditions },
      3: { cellWidth: steps },
      4: { cellWidth: expected },
    },
    rowPageBreak: 'avoid',
    showHead: 'everyPage',
  });
}
