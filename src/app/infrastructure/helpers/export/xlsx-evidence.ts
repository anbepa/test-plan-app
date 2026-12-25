import type * as ExcelJS from 'exceljs';
import type { AssetEvidence } from '@domain/models/hu-data.model';
import { EVIDENCE_PLACEHOLDER, scaleImageDimensions } from './export-image.utils';
import { addDataSheet } from './xlsx-data-sheet';
import { ALL_BORDERS, BLUE } from './xlsx-styles';

const STEP_COLUMN_CHARS = 45; // Ancho de "Paso a paso"
const PX_PER_CHAR = 7; // px por unidad de ancho de Excel (aprox.)
const PT_PER_PX = 0.75; // px a pt para el alto de fila (aprox.)
const EVIDENCE_AREA_PX = 980; // Ancho total del área de evidencias
const IMAGE_PADDING = 8;
/** Excel no permite filas de más de 409 pt: con una imagen más alta, se montaría sobre la siguiente. */
const MAX_ROW_HEIGHT = 409;
const MAX_IMAGE_HEIGHT = Math.floor(MAX_ROW_HEIGHT / PT_PER_PX) - IMAGE_PADDING * 2;

/** Hoja de un escenario: "Paso a paso" y tantas columnas de evidencia como el paso que más use. */
export interface EvidenceSheet {
  workbook: ExcelJS.Workbook;
  sheet: ExcelJS.Worksheet;
  cols: number;
  /** Última columna de evidencias (la primera es la 2). */
  lastCol: number;
  colPx: number;
  colChars: number;
}

/** Columnas físicas que ocupa una celda de la cuadrícula, y la evidencia que muestra. */
interface GridCell {
  from: number;
  to: number;
  evidence?: AssetEvidence;
}

export function evidenceSheet(workbook: ExcelJS.Workbook, sheet: ExcelJS.Worksheet, cols: number): EvidenceSheet {
  const colPx = Math.floor(EVIDENCE_AREA_PX / cols);
  const colChars = Math.max(24, Math.ceil((colPx + IMAGE_PADDING * 2) / PX_PER_CHAR));
  sheet.getColumn(1).width = STEP_COLUMN_CHARS;
  for (let c = 0; c < cols; c++) sheet.getColumn(2 + c).width = colChars;
  return { workbook, sheet, cols, lastCol: 1 + cols, colPx, colChars };
}

/** Fila de un paso sin imágenes. */
export function addPlaceholderRow({ sheet, cols, lastCol }: EvidenceSheet, heading: string): void {
  const row = sheet.addRow([heading, EVIDENCE_PLACEHOLDER]);
  row.getCell(1).alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
  row.getCell(1).border = ALL_BORDERS;
  if (cols > 1) sheet.mergeCells(row.number, 2, row.number, lastCol);
  row.getCell(2).font = { italic: true, color: { argb: 'FF6B7280' } };
  row.getCell(2).alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  for (let col = 2; col <= lastCol; col++) row.getCell(col).border = ALL_BORDERS;
  const action = heading.replace(/^\S+ /, '');
  row.height = Math.max(30, Math.min(120, Math.ceil(action.length / 40) * 15 + 20));
}

/** Cuadrícula de evidencias, llenada por filas. */
export function addEvidenceRows(
  view: EvidenceSheet,
  evidences: AssetEvidence[],
  { cols, rows }: { cols: number; rows: number },
): void {
  // Si el paso usa menos columnas que la hoja, cada celda abarca varias para llenar el ancho.
  const span = Math.max(1, Math.floor(view.cols / cols));
  const totalRows = Math.max(rows, Math.ceil(evidences.length / cols));
  for (let r = 0; r < totalRows; r++) {
    const cells = Array.from({ length: cols }, (_, c): GridCell => {
      const from = 2 + c * span;
      return { from, to: c === cols - 1 ? view.lastCol : from + span - 1, evidence: evidences[r * cols + c] };
    });
    if (cells.some(({ evidence }) => evidence?.description?.trim())) addDescriptionRow(view, cells, span);
    addImageRow(view, cells, span);
  }
}

/** Une las columnas de la celda y les pone borde. */
function mergeCell(sheet: ExcelJS.Worksheet, row: ExcelJS.Row, { from, to }: GridCell): void {
  if (to > from) sheet.mergeCells(row.number, from, row.number, to);
  for (let col = from; col <= to; col++) row.getCell(col).border = ALL_BORDERS;
}

function addDescriptionRow({ sheet, colChars }: EvidenceSheet, cells: GridCell[], span: number): void {
  const row = sheet.addRow([]);
  row.getCell(1).border = ALL_BORDERS;
  const texts = cells.map(({ evidence }) => (evidence?.description || '').trim());
  cells.forEach((gridCell, i) => {
    mergeCell(sheet, row, gridCell);
    const cell = row.getCell(gridCell.from);
    cell.value = texts[i];
    cell.font = { italic: true, bold: true, color: { argb: BLUE } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  const lines = Math.ceil(Math.max(...texts.map((text) => text.length)) / ((colChars * span) / 1.2));
  row.height = Math.max(18, Math.min(80, lines * 15 + 6));
}

/** Fila con el alto de su imagen más alta: la celda se ajusta a la imagen, no al revés. */
function addImageRow(view: EvidenceSheet, cells: GridCell[], span: number): void {
  const { sheet } = view;
  const maxWidth = Math.max(200, view.colPx * span - IMAGE_PADDING * 2);
  const sizes = cells.map(({ evidence }) =>
    evidence?.base64Data
      ? scaleImageDimensions(evidence.naturalWidth || 1280, evidence.naturalHeight || 720, maxWidth, MAX_IMAGE_HEIGHT)
      : { width: 0, height: 0 },
  );
  const tallest = Math.max(...sizes.map(({ height }) => height));

  const row = sheet.addRow([]);
  row.getCell(1).border = ALL_BORDERS;
  row.height = Math.max(24, Math.min(MAX_ROW_HEIGHT, Math.ceil((tallest + IMAGE_PADDING * 2) * PT_PER_PX)));
  cells.forEach((cell, i) => {
    mergeCell(sheet, row, cell);
    if (cell.evidence?.type === 'csv') linkToData(view, row.getCell(cell.from), cell.evidence);
    else if (cell.evidence?.base64Data) placeImage(view, row, cell, cell.evidence, sizes[i]);
  });
}

/** Los datos van completos en su propia hoja; en la celda queda el enlace. */
function linkToData({ workbook }: EvidenceSheet, cell: ExcelJS.Cell, evidence: AssetEvidence): void {
  const name = addDataSheet(workbook, evidence);
  cell.value = { text: `${evidence.fileName || 'Datos'}: ver la hoja "${name}"`, hyperlink: `#'${name}'!A1` };
  cell.font = { underline: true, color: { argb: BLUE } };
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
}

function placeImage(
  { workbook, sheet, colChars }: EvidenceSheet,
  row: ExcelJS.Row,
  { from, to }: GridCell,
  evidence: AssetEvidence,
  size: { width: number; height: number },
): void {
  const data = evidence.base64Data as string;
  const extension = (data.match(/^data:image\/([a-zA-Z]+);base64,/)?.[1] || 'png').toLowerCase();
  const imageId = workbook.addImage({
    base64: data.includes(',') ? data.split(',')[1] : data,
    extension: extension as 'png' | 'jpeg' | 'gif',
  });
  const colOffset = IMAGE_PADDING / (colChars * (to - from + 1) * PX_PER_CHAR);
  const rowOffset = (IMAGE_PADDING * PT_PER_PX) / row.height;
  sheet.addImage(imageId, {
    tl: { col: from - 1 + colOffset, row: row.number - 1 + rowOffset } as ExcelJS.Anchor,
    ext: size,
    editAs: 'oneCell',
  });
}
