import {
  AlignmentType,
  BookmarkEnd,
  BookmarkStart,
  HeadingLevel,
  InternalHyperlink,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { scenarioHeading } from './execution-steps';
import { EVIDENCE_PLACEHOLDER } from './export-image.utils';

/** Partes comunes de los documentos Word de una HU y de una ejecución. */

const BLUE = '2E74B5';

const centered = (text: string): Paragraph =>
  new Paragraph({ children: [new TextRun({ text, bold: true })], alignment: AlignmentType.CENTER });

/** Primera página: nombre de la HU y tabla de escenarios con enlace a cada uno (Normas APA). */
export function cover(
  huTitle: string,
  subtitle: string,
  cases: { title?: string }[],
  anchor: string,
): (Paragraph | Table)[] {
  const header = new TableRow({
    children: ['N°', 'Escenario de Prueba'].map((text) => new TableCell({ children: [centered(text)] })),
  });
  const rows = cases.map(({ title }, i) => {
    const text = new TextRun({ text: title || `Escenario ${i + 1}`, color: BLUE, bold: true });
    const link = new InternalHyperlink({ children: [text], anchor: `${anchor}_${i + 1}` });
    return new TableRow({
      children: [
        new TableCell({ children: [new Paragraph({ text: `${i + 1}`, alignment: AlignmentType.CENTER })] }),
        new TableCell({ children: [new Paragraph({ children: [link] })] }),
      ],
    });
  });
  return [
    new Paragraph({
      text: `Nombre de hu: ${huTitle}`,
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 400 },
    }),
    new Paragraph({
      text: subtitle,
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.CENTER,
      spacing: { after: 400 },
    }),
    new Table({ layout: TableLayoutType.AUTOFIT, alignment: AlignmentType.CENTER, rows: [header, ...rows] }),
  ];
}

/** Título del escenario, en página nueva y con el marcador al que apunta la portada. */
export function scenarioTitle(title: string | undefined, index: number, anchor: string): Paragraph {
  return new Paragraph({
    children: [
      new BookmarkStart(`${anchor}_${index + 1}`, index),
      new TextRun({ text: scenarioHeading(title, index), color: BLUE, bold: true }),
      new BookmarkEnd(index),
    ],
    heading: HeadingLevel.HEADING_1,
    pageBreakBefore: true,
    spacing: { after: 240 },
  });
}

/** Tabla "Paso a paso | Evidencias" (25% y 75% del ancho). */
export function stepsTable(rows: TableRow[]): Table {
  const headerCell = (text: string, size: number) =>
    new TableCell({
      width: { size, type: WidthType.PERCENTAGE },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ text, bold: true, underline: {} })],
        }),
      ],
    });
  const header = new TableRow({ children: [headerCell('Paso a paso', 25), headerCell('Evidencias', 75)] });
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [header, ...rows] });
}

export function stepRow(step: string, evidence: (Paragraph | Table)[], isGrid = false): TableRow {
  return new TableRow({
    children: [
      new TableCell({
        width: { size: 25, type: WidthType.PERCENTAGE },
        children: [new Paragraph({ text: step, alignment: AlignmentType.LEFT })],
      }),
      new TableCell({
        width: { size: 75, type: WidthType.PERCENTAGE },
        margins: isGrid ? { top: 0, bottom: 0, left: 0, right: 0 } : undefined,
        children: evidence,
      }),
    ],
  });
}

/** Texto que ocupa el lugar de la evidencia cuando no hay. */
export function emptyEvidence(): Paragraph[] {
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 120 },
      children: [new TextRun({ text: EVIDENCE_PLACEHOLDER, bold: true, underline: {} })],
    }),
    new Paragraph(''),
  ];
}

export function expectedResult(text: string | undefined): Paragraph {
  return new Paragraph({
    spacing: { before: 200, after: 200 },
    children: [new TextRun({ text: 'Resultado Esperado: ', bold: true }), new TextRun({ text: text || 'N/A' })],
  });
}
