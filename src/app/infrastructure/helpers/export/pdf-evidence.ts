import type jsPDF from 'jspdf';
import autoTable, { __createTable, type CellHookData, type RowInput, type UserOptions } from 'jspdf-autotable';
import type { AssetEvidence } from '@domain/models/hu-data.model';
import { logError } from '@shared/utils/log-error';
import { type TableCellView, columnWidths, tableView } from '@shared/utils/table-view';
import { configuredGrid, type ExecutionStep } from './execution-steps';
import { EVIDENCE_PLACEHOLDER, scaleImageDimensions } from './export-image.utils';

/** Ancho de la columna "Evidencias" (75% del ancho imprimible) y separación entre evidencias, en pt. */
export const EVIDENCE_COLUMN_WIDTH = 1079.81;
const GAP = 25;
const IMAGE_PADDING = 8;
const LINE_HEIGHT = 12;
const PLACEHOLDER_HEIGHT = 90;
/** Alto que reparten las filas de una cuadrícula, para que hasta tres queden en la misma página. */
const GRID_HEIGHT = 1100;
const MAX_IMAGE_HEIGHT = 675;
const MAX_IMAGE_HEIGHT_IN_COLUMNS = 450;
const MIN_IMAGE_HEIGHT = 360;
const MAX_IMAGE_WIDTH = 900;
/** Lo más alto que cabe en una página debajo del título: una tabla más larga sigue en la siguiente. */
const MAX_TABLE_HEIGHT = 1250;
const PT_PER_PX = 0.75;
/** Letra de las tablas de datos, en pt: la de Excel por defecto, y la de un CSV. */
const EXCEL_FONT_SIZE = 11;
const CSV_FONT_SIZE = 8;
const MIN_FONT_SIZE = 4;

/** Parte de una evidencia que se dibuja en un espacio de la cuadrícula. */
interface Piece {
  height: number;
  draw(doc: jsPDF, slot: Slot): void;
}

interface Slot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Fila del documento. Un paso ocupa varias, y cada una cabe en una página: así nada se corta. */
export interface EvidenceRow {
  height: number;
  draw(doc: jsPDF, cell: CellHookData['cell']): void;
}

/** Reparte las evidencias de un paso en filas, con el alto que necesita cada una. */
export function evidenceRows(doc: jsPDF, step: ExecutionStep): EvidenceRow[] {
  const evidences = step.evidences || [];
  if (!evidences.length) return [{ height: PLACEHOLDER_HEIGHT, draw: drawPlaceholder }, ...noteRow(doc, step.notes)];

  const { cols, rows: configured } = configuredGrid(step);
  const total = Math.max(configured, Math.ceil(evidences.length / cols));
  const width = (EVIDENCE_COLUMN_WIDTH - (cols + 1) * GAP) / cols;
  const maxHeight = Math.min(
    cols > 1 ? MAX_IMAGE_HEIGHT_IN_COLUMNS : MAX_IMAGE_HEIGHT,
    Math.max(MIN_IMAGE_HEIGHT, GRID_HEIGHT / total),
  );

  const rows = Array.from({ length: Math.ceil(evidences.length / cols) }, (_, r) => {
    const pieces = evidences
      .slice(r * cols, (r + 1) * cols)
      .map((evidence) => piecesOf(doc, evidence, width, maxHeight));
    // Una tabla larga trae varias partes: cada una va en su propia fila.
    const parts = Math.max(...pieces.map((list) => list.length));
    return Array.from({ length: parts }, (_unused, part) =>
      gridRow(
        pieces.map((list) => list[part]),
        cols,
        width,
      ),
    );
  }).flat();
  return [...rows, ...noteRow(doc, step.notes)];
}

function gridRow(pieces: (Piece | undefined)[], cols: number, width: number): EvidenceRow {
  const height = Math.max(...pieces.map((piece) => piece?.height ?? 0));
  return {
    height: height + GAP,
    draw: (doc, cell) => {
      for (let c = 0; c < cols; c++) {
        const slot = { x: cell.x + GAP + c * (width + GAP), y: cell.y + GAP / 2, width, height };
        drawBorder(doc, slot);
        try {
          pieces[c]?.draw(doc, slot);
        } catch (err) {
          logError('Error al dibujar una evidencia en el PDF', err);
        }
      }
    },
  };
}

function noteRow(doc: jsPDF, note: string | undefined): EvidenceRow[] {
  if (!note?.trim()) return [];
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(10);
  const lines: string[] = doc.splitTextToSize(`Nota: ${note.trim()}`, EVIDENCE_COLUMN_WIDTH - 2 * GAP);
  return [
    {
      height: lines.length * LINE_HEIGHT + GAP / 2,
      draw: (target, cell) => {
        target.setFont('helvetica', 'italic');
        target.setFontSize(10);
        target.text(lines, cell.x + GAP, cell.y + LINE_HEIGHT);
      },
    },
  ];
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

// ── Contenido de cada evidencia ──

function piecesOf(doc: jsPDF, evidence: AssetEvidence, width: number, maxHeight: number): Piece[] {
  const inner = width - 2 * IMAGE_PADDING;
  const description = descriptionLines(doc, evidence, inner);
  const top = IMAGE_PADDING + description.length * LINE_HEIGHT;
  const drawDescription = (target: jsPDF, slot: Slot) => {
    if (!description.length) return;
    target.setFont('helvetica', 'italic');
    target.setFontSize(9);
    target.setTextColor(85, 85, 85);
    target.text(description, slot.x + slot.width / 2, slot.y + IMAGE_PADDING + 8, { align: 'center' });
    target.setTextColor(0, 0, 0);
  };
  if (evidence.type === 'csv') return tablePieces(doc, evidence, inner, top, drawDescription);

  const base64 = evidence.base64Data;
  if (!base64) return [{ height: PLACEHOLDER_HEIGHT, draw: drawDescription }];
  const natural = [evidence.naturalWidth || 1280, evidence.naturalHeight || 720] as const;
  const size = scaleImageDimensions(...natural, Math.min(inner, MAX_IMAGE_WIDTH), maxHeight);
  const draw = (target: jsPDF, slot: Slot) => {
    drawDescription(target, slot);
    // Centrada en lo que queda debajo de la descripción.
    const free = slot.height - top - IMAGE_PADDING - size.height;
    const format = base64.match(/data:image\/([a-zA-Z]+);/)?.[1] || 'PNG';
    const x = slot.x + (slot.width - size.width) / 2;
    // Sin comprimir, cada captura de pantalla sumaría unos 6 MB al archivo.
    target.addImage(base64, format, x, slot.y + top + free / 2, size.width, size.height, undefined, 'FAST');
  };
  return [{ height: top + size.height + IMAGE_PADDING, draw }];
}

function descriptionLines(doc: jsPDF, { description }: AssetEvidence, width: number): string[] {
  if (!description?.trim()) return [];
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(9);
  return doc.splitTextToSize(description.trim(), width) as string[];
}

/** Tabla con el formato del Excel: se reduce si no cabe a lo ancho y se parte si no cabe a lo alto. */
function tablePieces(
  doc: jsPDF,
  evidence: AssetEvidence,
  width: number,
  top: number,
  drawDescription: Piece['draw'],
): Piece[] {
  const total = evidence.tabularData?.length ?? 0;
  if (!total) return [{ height: PLACEHOLDER_HEIGHT, draw: drawDescription }];
  const natural = columnWidths(evidence).map((px) => px * PT_PER_PX);
  const naturalWidth = natural.reduce((sum, value) => sum + value, 0);
  const scale = Math.min(1, width / naturalWidth);
  const options = tableOptions(evidence, natural, scale);
  const rowOf = rowInput(evidence, scale);
  const rows = Array.from({ length: total }, (_, row) => rowOf(row));
  const heights = __createTable(doc, { ...options, body: rows }).body.map((row) => row.height);

  const hasHeader = evidence.csvConfig?.hasHeader ?? true;
  return splitByHeight(heights, MAX_TABLE_HEIGHT - top, hasHeader).map(({ from, to, height }, part) => ({
    height: top + height + IMAGE_PADDING,
    draw: (target, slot) => {
      if (part === 0) drawDescription(target, slot);
      const left = slot.x + (slot.width - naturalWidth * scale) / 2;
      const body = [...(part > 0 && hasHeader ? [rows[0]] : []), ...rows.slice(from, to)];
      autoTable(target, { ...options, body, startY: slot.y + top, margin: { left, right: 0, top: 0, bottom: 0 } });
    },
  }));
}

/** Agrupa las filas en partes que no pasen del alto indicado; el encabezado se repite en cada una. */
function splitByHeight(heights: number[], max: number, hasHeader: boolean) {
  const parts = [{ from: 0, to: 0, height: 0 }];
  heights.forEach((height, row) => {
    let part = parts[parts.length - 1];
    if (part.to > part.from && part.height + height > max) {
      part = { from: row, to: row, height: hasHeader ? heights[0] : 0 };
      parts.push(part);
    }
    part.to = row + 1;
    part.height += height;
  });
  return parts;
}

function tableOptions({ tableFormat }: AssetEvidence, widths: number[], scale: number): UserOptions {
  return {
    theme: 'plain',
    tableWidth: 'wrap',
    styles: {
      font: 'helvetica',
      fontSize: Math.max(MIN_FONT_SIZE, (tableFormat ? EXCEL_FONT_SIZE : CSV_FONT_SIZE) * scale),
      cellPadding: Math.max(1, 3 * scale),
      lineColor: [203, 213, 225],
      lineWidth: 0.4,
      textColor: 0,
      overflow: 'linebreak',
      valign: 'middle',
    },
    columnStyles: Object.fromEntries(
      widths.map((value, column) => [column, { cellWidth: value * scale, minCellWidth: 0 }]),
    ),
  };
}

function rowInput(evidence: AssetEvidence, scale: number): (row: number) => RowInput {
  const hasHeader = evidence.csvConfig?.hasHeader ?? true;
  const cellsOf = tableView(evidence);
  const content = (cell: TableCellView, isHeader: boolean) => {
    const { style } = cell;
    const isBold = style.bold ?? isHeader;
    const fontStyle = `${isBold ? 'bold' : ''}${style.italic ? 'italic' : ''}` || 'normal';
    const fill = style.fill ?? (isHeader ? '#F1F5F9' : undefined);
    return {
      content: cell.text,
      colSpan: cell.colSpan,
      styles: {
        fontStyle: fontStyle as 'normal' | 'bold' | 'italic' | 'bolditalic',
        halign: style.align ?? ('left' as const),
        lineWidth: { top: cell.joinsAbove ? 0 : 0.4, bottom: cell.joinsBelow ? 0 : 0.4, left: 0.4, right: 0.4 },
        ...(fill && { fillColor: fill }),
        ...(style.color && { textColor: style.color }),
        ...(style.size && { fontSize: Math.max(MIN_FONT_SIZE, style.size * scale) }),
      },
    };
  };
  return (row) => cellsOf(row).map((cell) => content(cell, hasHeader && row === 0));
}
