import {
  AlignmentType,
  BorderStyle,
  ImageRun,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalMergeType,
  WidthType,
} from 'docx';
import type { AssetEvidence } from '@domain/models/hu-data.model';
import { logError } from '@shared/utils/log-error';
import { type TableCellView, columnWidths, tableView } from '@shared/utils/table-view';
import { EVIDENCE_WIDTH, emptyEvidence } from './docx-parts';
import { scaleImageDimensions } from './export-image.utils';

const TWIP_PER_PX = 15;
/** Margen a los lados de cada celda y holgura para que la imagen nunca toque el borde. */
const CELL_MARGIN = 108;
const SLACK = 24;
const MAX_IMAGE_WIDTH = 900;
const MAX_IMAGE_HEIGHT = 675;
const MAX_GRID_IMAGE_HEIGHT = 450;
/** Letra de las tablas de datos, en puntos: la de Excel por defecto, y la de un CSV. */
const EXCEL_FONT_SIZE = 11;
const CSV_FONT_SIZE = 8;
const MIN_FONT_SIZE = 5;

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'auto' };
const GRID_BORDER = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
const DATA_BORDER = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };

/** Espacio que tiene una evidencia: el ancho útil de su celda, en twips, y el alto máximo en píxeles. */
interface Slot {
  width: number;
  maxHeight: number;
}

/** Evidencias de un paso: una sola ocupa la celda; varias van en la cuadrícula que eligió el usuario. */
export function buildEvidenceGrid(
  evidences: AssetEvidence[],
  cols: number = 1,
  rows: number = 1,
  notes?: string,
): (Paragraph | Table)[] {
  if (!evidences?.length) return [...emptyEvidence(), ...noteContent(notes)];
  // Con más evidencias que espacios se agregan filas, para no perder ninguna.
  const totalRows = Math.max(rows, Math.ceil(evidences.length / cols));
  if (cols === 1 && totalRows === 1) {
    const slot = { width: usableWidth(EVIDENCE_WIDTH), maxHeight: MAX_IMAGE_HEIGHT };
    return [...evidenceContent(evidences[0], slot), ...noteContent(notes)];
  }

  const columnWidth = Math.floor(EVIDENCE_WIDTH / cols);
  const slot = { width: usableWidth(columnWidth), maxHeight: MAX_GRID_IMAGE_HEIGHT };
  const gridRow = (_: unknown, row: number) =>
    new TableRow({
      children: Array.from({ length: cols }, (_unused, column) => {
        const evidence = evidences[row * cols + column];
        return new TableCell({
          width: { size: columnWidth, type: WidthType.DXA },
          margins: { left: CELL_MARGIN, right: CELL_MARGIN },
          // Un espacio vacío queda con alto, para que la celda se vea.
          children: evidence
            ? evidenceContent(evidence, slot)
            : [new Paragraph({ text: ' ', spacing: { before: 200, after: 200 } })],
        });
      }),
    });
  const grid = new Table({
    width: { size: columnWidth * cols, type: WidthType.DXA },
    columnWidths: Array.from({ length: cols }, () => columnWidth),
    layout: TableLayoutType.FIXED,
    borders: {
      top: NO_BORDER,
      bottom: NO_BORDER,
      left: NO_BORDER,
      right: NO_BORDER,
      insideHorizontal: GRID_BORDER,
      insideVertical: GRID_BORDER,
    },
    rows: Array.from({ length: totalRows }, gridRow),
  });
  // Word exige un párrafo después de una tabla que termina la celda.
  return [grid, ...(notes?.trim() ? noteContent(notes) : [new Paragraph('')])];
}

const usableWidth = (cellWidth: number): number => cellWidth - 2 * CELL_MARGIN - SLACK;

function noteContent(notes: string | undefined): Paragraph[] {
  if (!notes?.trim()) return [];
  return [
    new Paragraph({
      spacing: { before: 60, after: 60 },
      children: [new TextRun({ text: 'Nota: ', bold: true }), new TextRun({ text: notes, italics: true })],
    }),
  ];
}

function evidenceContent(evidence: AssetEvidence, slot: Slot): (Paragraph | Table)[] {
  try {
    if (evidence.type === 'csv') return dataContent(evidence, slot);
    return evidence.base64Data ? imageContent(evidence, evidence.base64Data, slot) : [new Paragraph('')];
  } catch (err) {
    logError('Error al incrustar evidencia en DOCX', err);
    const text = `[Error al cargar ${evidence.type === 'csv' ? 'datos' : 'imagen'}]`;
    return [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 120, after: 120 },
        children: [new TextRun({ text, bold: true, color: 'FF0000' })],
      }),
    ];
  }
}

function descriptionContent({ description }: AssetEvidence): Paragraph[] {
  if (!description?.trim()) return [];
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 60 },
      children: [new TextRun({ text: description.trim(), italics: true, size: 18, color: '555555' })],
    }),
  ];
}

/** Imagen centrada, con su descripción arriba si la tiene. */
function imageContent(evidence: AssetEvidence, dataUrl: string, slot: Slot): Paragraph[] {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('Formato base64 inválido');
  const type = (match[1].split('/')[1]?.replace('jpeg', 'jpg') as 'jpg' | 'png' | 'gif' | 'bmp') || 'png';
  const data = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0));
  const transformation = scaleImageDimensions(
    evidence.naturalWidth || 1280,
    evidence.naturalHeight || 720,
    Math.min(MAX_IMAGE_WIDTH, Math.floor(slot.width / TWIP_PER_PX)),
    slot.maxHeight,
  );
  const description = descriptionContent(evidence);
  return [
    ...description,
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: description.length ? 0 : 120, after: 120 },
      children: [new ImageRun({ data, transformation, type })],
    }),
  ];
}

/** Tabla de datos con el formato del Excel. Si no cabe a lo ancho se reduce completa, también la letra. */
function dataContent(evidence: AssetEvidence, slot: Slot): (Paragraph | Table)[] {
  const rows = evidence.tabularData;
  if (!rows?.length) return [new Paragraph('')];
  const natural = columnWidths(evidence).map((px) => px * TWIP_PER_PX);
  const scale = Math.min(1, slot.width / natural.reduce((sum, width) => sum + width, 0));
  const widths = natural.map((width) => Math.floor(width * scale));
  const hasHeader = evidence.csvConfig?.hasHeader ?? true;
  const cellsOf = tableView(evidence);
  const baseSize = evidence.tableFormat ? EXCEL_FONT_SIZE : CSV_FONT_SIZE;

  const dataCell = (cell: TableCellView, isHeader: boolean) => {
    const { style } = cell;
    const fill = style.fill ?? (isHeader ? '#F1F5F9' : undefined);
    const points = Math.max(MIN_FONT_SIZE, (style.size ?? baseSize) * scale);
    return new TableCell({
      columnSpan: cell.colSpan,
      verticalMerge: verticalMerge(cell),
      width: { size: spanWidth(widths, cell), type: WidthType.DXA },
      margins: { left: 60, right: 60, top: 20, bottom: 20 },
      shading: fill ? { fill: fill.slice(1).toUpperCase(), type: ShadingType.CLEAR } : undefined,
      children: [
        new Paragraph({
          alignment: style.align ?? (evidence.tableFormat ? AlignmentType.LEFT : AlignmentType.CENTER),
          children: [
            new TextRun({
              text: cell.text,
              bold: style.bold ?? isHeader,
              italics: style.italic,
              underline: style.underline ? {} : undefined,
              color: style.color?.slice(1),
              size: Math.round(points * 2),
            }),
          ],
        }),
      ],
    });
  };

  return [
    ...descriptionContent(evidence),
    new Table({
      alignment: AlignmentType.CENTER,
      width: { size: widths.reduce((sum, width) => sum + width, 0), type: WidthType.DXA },
      columnWidths: widths,
      layout: TableLayoutType.FIXED,
      rows: rows.map(
        (_, row) => new TableRow({ children: cellsOf(row).map((cell) => dataCell(cell, hasHeader && row === 0)) }),
      ),
      borders: {
        top: DATA_BORDER,
        bottom: DATA_BORDER,
        left: DATA_BORDER,
        right: DATA_BORDER,
        insideHorizontal: DATA_BORDER,
        insideVertical: DATA_BORDER,
      },
    }),
    new Paragraph(''), // Espaciador
  ];
}

const spanWidth = (widths: number[], { column, colSpan }: TableCellView): number =>
  widths.slice(column, column + colSpan).reduce((sum, width) => sum + width, 0);

function verticalMerge({ joinsAbove, joinsBelow }: TableCellView) {
  if (joinsAbove) return VerticalMergeType.CONTINUE;
  return joinsBelow ? VerticalMergeType.RESTART : undefined;
}
