import type jsPDF from 'jspdf';
import autoTable, { type CellHookData, type RowInput } from 'jspdf-autotable';
import type { AssetEvidence } from '@domain/models/hu-data.model';
import { configuredGrid, type ExecutionStep } from './execution-steps';
import { EVIDENCE_PLACEHOLDER, scaleImageDimensions } from './export-image.utils';
import { logError } from '@shared/utils/log-error';

/** Ancho de la columna "Evidencias" (75% del ancho imprimible) y separación entre evidencias, en pt. */
export const EVIDENCE_COLUMN_WIDTH = 1079.81;
const CELL_GAP = 25;
const IMAGE_PADDING = 8;
const DESCRIPTION_HEIGHT = 20;

/** Distribución de las evidencias de un paso dentro de su celda del PDF. */
export interface PdfStepLayout {
  evidences: AssetEvidence[];
  grid: (AssetEvidence | null)[][];
  rowHeights: number[];
  cols: number;
  rows: number;
  colWidth: number;
  /** Alto total que necesita la celda, con separaciones y nota. */
  height: number;
  notes?: string;
}

/** Hueco de la cuadrícula donde se dibuja una evidencia. */
interface Slot {
  x: number;
  y: number;
  width: number;
  height: number;
}

const naturalSize = (ev: AssetEvidence): [number, number] => [ev.naturalWidth || 1280, ev.naturalHeight || 720];

function maxImageHeight(cols: number, rows: number): number {
  if (cols > 1) return Math.min(450, 1100 / rows);
  return rows === 1 ? 675 : Math.min(675, 1100 / rows);
}

function evidenceHeight(ev: AssetEvidence, maxWidth: number, maxHeight: number, isSingle: boolean): number {
  if (ev.type === 'csv') return (ev.tabularData?.length || 0) * 18 + 10;
  const { height } = scaleImageDimensions(...naturalSize(ev), maxWidth, maxHeight);
  return height + (isSingle ? 20 : 0) + (ev.description?.trim() ? DESCRIPTION_HEIGHT : 0);
}

/** Calcula la cuadrícula y las alturas antes de dibujar la tabla. */
export function layoutStep(step: ExecutionStep, evidences: AssetEvidence[]): PdfStepLayout {
  const { cols, rows: configuredRows } = configuredGrid(step);
  const rows = Math.max(configuredRows, Math.ceil(evidences.length / cols));
  const colWidth = (EVIDENCE_COLUMN_WIDTH - (cols + 1) * CELL_GAP) / cols;
  const maxWidth = Math.min(colWidth, 900 / cols);
  const maxHeight = maxImageHeight(cols, rows);

  const grid = evidences.length
    ? Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => evidences[r * cols + c] ?? null))
    : [];
  const rowHeights = evidences.length
    ? grid.map((row) =>
        Math.max(0, ...row.map((ev) => (ev ? evidenceHeight(ev, maxWidth, maxHeight, cols === 1 && rows === 1) : 0))),
      )
    : [40]; // alto del texto que reemplaza a la evidencia

  const height =
    rowHeights.reduce((sum, value) => sum + value, 0) +
    (rowHeights.length + 1) * CELL_GAP +
    (step.notes?.trim() ? 25 : 0);
  return { evidences, grid, rowHeights, cols, rows, colWidth, height, notes: step.notes };
}

/** Dibuja la celda "Evidencias" de un paso: su cuadrícula y su nota, o el texto de "sin evidencia". */
export function drawEvidenceCell(doc: jsPDF, layout: PdfStepLayout, cell: CellHookData['cell']): void {
  if (layout.evidences.length === 0) {
    drawPlaceholder(doc, cell);
    return;
  }
  let y = cell.y + CELL_GAP;
  for (let r = 0; r < layout.rows; r++) {
    const height = layout.rowHeights[r];
    for (let c = 0; c < layout.cols; c++) {
      const slot = { x: cell.x + CELL_GAP + c * (layout.colWidth + CELL_GAP), y, width: layout.colWidth, height };
      if (layout.cols > 1 || layout.rows > 1) drawBorder(doc, slot);
      const evidence = layout.grid[r]?.[c];
      if (evidence) drawEvidence(doc, evidence, slot);
    }
    y += height + CELL_GAP;
  }
  if (layout.notes?.trim()) drawNote(doc, layout.notes, cell.x + CELL_GAP, y);
}

function drawPlaceholder(doc: jsPDF, cell: CellHookData['cell']): void {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  const width = doc.getTextWidth(EVIDENCE_PLACEHOLDER);
  const x = cell.x + (EVIDENCE_COLUMN_WIDTH - width) / 2;
  const y = cell.y + (cell.height + 11) / 2 - 3;
  doc.text(EVIDENCE_PLACEHOLDER, x, y);
  doc.setDrawColor(0);
  doc.setLineWidth(0.5);
  doc.line(x, y + 2, x + width, y + 2);
}

function drawBorder(doc: jsPDF, slot: Slot): void {
  doc.setDrawColor(0);
  doc.setLineWidth(0.5);
  doc.rect(slot.x, slot.y, slot.width, slot.height);
}

function drawNote(doc: jsPDF, note: string, x: number, y: number): void {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Nota: ', x, y);
  const labelWidth = doc.getTextWidth('Nota: ');
  doc.setFont('helvetica', 'italic');
  doc.text(note, x + labelWidth, y);
}

function drawEvidence(doc: jsPDF, evidence: AssetEvidence, slot: Slot): void {
  if (evidence.type === 'csv') {
    drawData(doc, evidence, slot);
    return;
  }
  if (!evidence.base64Data) return;
  try {
    drawImage(doc, evidence, evidence.base64Data, slot);
  } catch (err) {
    logError('Error drawing image inside autoTable cell', err);
  }
}

function drawImage(doc: jsPDF, evidence: AssetEvidence, base64: string, slot: Slot): void {
  // El borde va primero: siempre cubre toda la celda de la cuadrícula.
  drawBorder(doc, slot);

  const description = evidence.description?.trim() || '';
  if (description) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(85, 85, 85);
    const x = slot.x + (slot.width - doc.getTextWidth(description)) / 2;
    doc.text(description, x, slot.y + IMAGE_PADDING + 10);
    doc.setTextColor(0, 0, 0);
  }

  // Imagen centrada debajo de la descripción.
  const top = description ? DESCRIPTION_HEIGHT : 0;
  const availableHeight = slot.height - top - 2 * IMAGE_PADDING;
  const size = scaleImageDimensions(...naturalSize(evidence), slot.width - 2 * IMAGE_PADDING, availableHeight);
  const x = slot.x + (slot.width - size.width) / 2;
  const y = slot.y + top + IMAGE_PADDING + Math.max(0, (availableHeight - size.height) / 2);
  const format = base64.match(/data:image\/([a-zA-Z]+);/)?.[1] || 'PNG';
  doc.addImage(base64, format, x, y, size.width, size.height);
}

function rgb(hexColor: string): [number, number, number] {
  const hex = hexColor.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(hex.substring(i, i + 2), 16)) as [number, number, number];
}

/**
 * Tabla de datos dentro de la celda. No se usa `tableWidth`: con muchas columnas cada una quedaría
 * de unos pocos pt. Se limita con el margen derecho para que las columnas se repartan el espacio.
 */
function drawData(doc: jsPDF, evidence: AssetEvidence, slot: Slot): void {
  const hasHeader = evidence.csvConfig?.hasHeader ?? true;
  const rows = (evidence.tabularData ?? []) as RowInput[];
  const right = doc.internal.pageSize.getWidth() - (slot.x + slot.width);
  autoTable(doc, {
    startY: slot.y,
    margin: { left: slot.x, right: Math.max(right, 0) },
    head: hasHeader ? [rows[0]] : undefined,
    body: hasHeader ? rows.slice(1) : rows,
    theme: 'grid',
    styles: {
      fontSize: 6,
      cellPadding: 1.5,
      lineWidth: 0.3,
      lineColor: [226, 232, 240],
      overflow: 'linebreak',
      minCellWidth: 15,
    },
    headStyles: { fillColor: [241, 245, 249], textColor: [0, 0, 0], fontStyle: 'bold', fontSize: 6 },
    didParseCell: ({ row, cell }) => {
      const color = evidence.rowColors?.[row.index + (hasHeader ? 1 : 0)];
      if (color && color !== 'transparent') cell.styles.fillColor = rgb(color);
    },
  });
}
