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
import type { AssetEvidence } from '@shared/models/hu-data.model';
import { EVIDENCE_PLACEHOLDER, scaleImageDimensions } from './export-image.utils';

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

  if (notes?.trim()) {
    paragraphs.push(
      new Paragraph({
        spacing: { before: 60, after: 60 },
        children: [new TextRun({ text: 'Nota: ', bold: true }), new TextRun({ text: notes, italics: true })],
      }),
    );
  }

  return paragraphs;
}

/**
 * Construye el contenido de la celda de evidencias.
 * Si hay imágenes, las incrusta; si no, muestra el placeholder.
 */
function buildEvidenceCellContent(
  evidences: AssetEvidence[],
  notes?: string,
  isNestedCell: boolean = false,
  cols: number = 1,
): (Paragraph | Table)[] {
  const paragraphs: (Paragraph | Table)[] = [];

  if (!evidences || evidences.length === 0) {
    if (isNestedCell) {
      // Dejar espacio vacío, pero con un size o spacing para que la celda mantenga forma visible
      return [
        new Paragraph({
          text: ' ',
          spacing: { before: 200, after: 200 },
        }),
      ];
    } else {
      paragraphs.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 120, after: 120 },
          children: [
            new TextRun({
              text: EVIDENCE_PLACEHOLDER,
              bold: true,
              underline: {},
            }),
          ],
        }),
      );
      paragraphs.push(new Paragraph(''));
    }
  } else {
    evidences.forEach((evidence) => {
      try {
        if (evidence.type === 'csv' && evidence.tabularData) {
          paragraphs.push(...buildTabularDataParagraphs(evidence));
          return;
        }

        const dataUrl = evidence.base64Data;
        if (!dataUrl) return;

        // Extraer mime type y datos base64 del data URL
        const mimeMatch = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (!mimeMatch) throw new Error('Formato base64 inválido');

        const mimeType = mimeMatch[1]; // ej: "image/png", "image/jpeg"
        const base64Str = mimeMatch[2];

        // Convertir base64 a Uint8Array (compatible con browser, sin Buffer)
        const binaryStr = atob(base64Str);
        const bytes = new Uint8Array(binaryStr.length);
        for (let i = 0; i < binaryStr.length; i++) {
          bytes[i] = binaryStr.charCodeAt(i);
        }

        // Tipo para docx: extraer "png", "jpg", etc.
        const imgType = (mimeType.split('/')[1]?.replace('jpeg', 'jpg') as 'jpg' | 'png' | 'gif' | 'bmp') || 'png';

        const dims = scaleImageDimensions(
          evidence.naturalWidth || 1280,
          evidence.naturalHeight || 720,
          isNestedCell ? Math.max(100, 900 / cols) : 900,
          isNestedCell ? 450 : 675,
        );

        // Descripción de la imagen (si existe) (ahora ARRIBA de la imagen)
        if (evidence.description?.trim()) {
          paragraphs.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 120, after: 60 },
              children: [
                new TextRun({
                  text: evidence.description.trim(),
                  italics: true,
                  size: 18,
                  color: '555555',
                }),
              ],
            }),
          );
        }

        paragraphs.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: evidence.description?.trim() ? 0 : 120, after: 120 },
            children: [
              new ImageRun({
                data: bytes,
                transformation: { width: dims.width, height: dims.height },
                type: imgType,
              }),
            ],
          }),
        );
      } catch (err) {
        console.error('Error al incrustar evidencia en DOCX:', err);
        paragraphs.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: 120 },
            children: [
              new TextRun({
                text: `[Error al cargar ${evidence.type === 'csv' ? 'datos' : 'imagen'}]`,
                bold: true,
                color: 'FF0000',
              }),
            ],
          }),
        );
      }
    });
  }

  if (notes?.trim()) {
    paragraphs.push(
      new Paragraph({
        spacing: { before: 60, after: 60 },
        children: [new TextRun({ text: 'Nota: ', bold: true }), new TextRun({ text: notes, italics: true })],
      }),
    );
  }

  return paragraphs;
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
