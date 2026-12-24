import {
  AlignmentType,
  BorderStyle,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  ImageRun,
  TableLayoutType,
  ShadingType,
} from 'docx';
import type { AssetEvidence } from '@domain/models/hu-data.model';
import { emptyEvidence } from './docx-parts';
import { scaleImageDimensions } from './export-image.utils';
import { logError } from '@shared/utils/log-error';

/**
 * Construye un grid anidado (tabla) para las evidencias si el usuario ha configurado cols > 1 o rows > 1
 */
export function buildEvidenceGrid(
  evidences: AssetEvidence[],
  cols: number = 1,
  rows: number = 1,
  notes?: string,
): Array<Paragraph | Table> {
  if (!evidences || evidences.length === 0) {
    return buildEvidenceCellContent(evidences, notes);
  }

  const validCols = Math.max(1, cols || 1);
  let validRows = Math.max(1, rows || 1);

  // Auto-calcular filas necesarias para no perder evidencias
  const requiredRows = Math.ceil(evidences.length / validCols);
  if (requiredRows > validRows) {
    validRows = requiredRows;
  }

  if (validCols === 1 && validRows === 1) {
    return buildEvidenceCellContent(evidences, notes);
  }

  const paragraphs: Array<Paragraph | Table> = [];
  const tableRows: TableRow[] = [];
  let evIndex = 0;

  for (let r = 0; r < validRows; r++) {
    const tableCells: TableCell[] = [];
    for (let c = 0; c < validCols; c++) {
      const cellEvidences = evIndex < evidences.length ? [evidences[evIndex]] : [];
      tableCells.push(
        new TableCell({
          width: { size: 100 / validCols, type: WidthType.PERCENTAGE },
          children: buildEvidenceCellContent(cellEvidences, undefined, true, validCols),
        }),
      );
      evIndex++;
    }
    tableRows.push(new TableRow({ children: tableCells }));
  }

  paragraphs.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      layout: TableLayoutType.FIXED,
      borders: {
        top: { style: BorderStyle.NONE, size: 0, color: 'auto' },
        bottom: { style: BorderStyle.NONE, size: 0, color: 'auto' },
        left: { style: BorderStyle.NONE, size: 0, color: 'auto' },
        right: { style: BorderStyle.NONE, size: 0, color: 'auto' },
        insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
        insideVertical: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
      },
      rows: tableRows,
    }),
  );

  return [...paragraphs, ...noteContent(notes)];
}

/** Contenido de la celda: las evidencias o, si no hay, el texto que las reemplaza. */
function buildEvidenceCellContent(
  evidences: AssetEvidence[],
  notes?: string,
  isNestedCell: boolean = false,
  cols: number = 1,
): (Paragraph | Table)[] {
  if (evidences?.length) {
    return [...evidences.flatMap((evidence) => evidenceContent(evidence, isNestedCell, cols)), ...noteContent(notes)];
  }
  // En la cuadrícula queda un espacio vacío con alto, para que la celda se vea.
  if (isNestedCell) return [new Paragraph({ text: ' ', spacing: { before: 200, after: 200 } })];
  return [...emptyEvidence(), ...noteContent(notes)];
}

function noteContent(notes: string | undefined): Paragraph[] {
  if (!notes?.trim()) return [];
  return [
    new Paragraph({
      spacing: { before: 60, after: 60 },
      children: [new TextRun({ text: 'Nota: ', bold: true }), new TextRun({ text: notes, italics: true })],
    }),
  ];
}

function evidenceContent(evidence: AssetEvidence, isNestedCell: boolean, cols: number): (Paragraph | Table)[] {
  try {
    if (evidence.type === 'csv' && evidence.tabularData) return buildTabularDataParagraphs(evidence);
    if (!evidence.base64Data) return [];
    return imageContent(evidence, evidence.base64Data, isNestedCell, cols);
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

/** Imagen centrada, con su descripción arriba si la tiene. */
function imageContent(evidence: AssetEvidence, dataUrl: string, isNestedCell: boolean, cols: number): Paragraph[] {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('Formato base64 inválido');
  const type = (match[1].split('/')[1]?.replace('jpeg', 'jpg') as 'jpg' | 'png' | 'gif' | 'bmp') || 'png';
  const data = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0));
  const transformation = scaleImageDimensions(
    evidence.naturalWidth || 1280,
    evidence.naturalHeight || 720,
    isNestedCell ? Math.max(100, 900 / cols) : 900,
    isNestedCell ? 450 : 675,
  );

  const description = evidence.description?.trim();
  const image = new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: description ? 0 : 120, after: 120 },
    children: [new ImageRun({ data, transformation, type })],
  });
  if (!description) return [image];
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 60 },
      children: [new TextRun({ text: description, italics: true, size: 18, color: '555555' })],
    }),
    image,
  ];
}

/**
 * Crea una tabla de Word a partir de AssetEvidence de tipo CSV.
 */
function buildTabularDataParagraphs(evidence: AssetEvidence): (Paragraph | Table)[] {
  if (!evidence.tabularData || evidence.tabularData.length === 0) return [];

  const hasHeader = evidence.csvConfig?.hasHeader ?? true;
  const rows: TableRow[] = [];

  evidence.tabularData.forEach((row, rIndex) => {
    const rowColor =
      evidence.rowColors && evidence.rowColors[rIndex] && evidence.rowColors[rIndex] !== 'transparent'
        ? evidence.rowColors[rIndex].replace('#', '')
        : undefined;

    const cells: TableCell[] = row.map((cell) => {
      const fill = rowColor || (hasHeader && rIndex === 0 ? 'F1F5F9' : undefined);

      return new TableCell({
        shading: fill ? { fill: fill.toUpperCase(), type: ShadingType.CLEAR } : undefined,
        children: [
          new Paragraph({
            children: [
              new TextRun({
                text: String(cell || ''),
                bold: hasHeader && rIndex === 0,
                size: 16, // 8pt aprox
              }),
            ],
            alignment: AlignmentType.CENTER,
          }),
        ],
      });
    });
    rows.push(new TableRow({ children: cells }));
  });

  const wordTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      bottom: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      left: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      right: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
      insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
    },
  });

  return [
    wordTable,
    new Paragraph(''), // Espaciador
  ];
}
