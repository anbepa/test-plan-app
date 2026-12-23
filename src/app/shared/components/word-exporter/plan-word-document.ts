import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { HUData } from '@domain/models/hu-data.model';

/**
 * Documento Word del plan de pruebas (formato APA), con el mismo orden que la vista previa.
 * Se carga bajo demanda desde `WordExporterComponent` para que `docx` no pese en la pantalla.
 */
export interface PlanDocument {
  title: string;
  repositoryLink: string;
  outOfScope: string;
  strategy: string;
  limitations: string;
  assumptions: string;
  team: string;
  huList: HUData[];
}

const INCH = 1440; // en twips
const HEADER_FILL = 'f0f0f0';
/** Ancho de las columnas Rol, Nombre y Responsabilidades, en porcentaje. */
const TEAM_COLUMNS = [30, 35, 35];

export function buildPlanDocument(plan: PlanDocument): Promise<Blob> {
  const margin = { top: INCH, right: INCH, bottom: INCH, left: INCH };
  return Packer.toBlob(new Document({ sections: [{ properties: { page: { margin } }, children: planContent(plan) }] }));
}

function planContent(plan: PlanDocument): (Paragraph | Table)[] {
  return [
    new Paragraph({
      text: `Plan de Pruebas: ${plan.title}`,
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.CENTER,
      spacing: { after: 400, before: 200 },
    }),
    new Paragraph({
      children: [
        new TextRun({ text: 'Repositorio: ', bold: true }),
        new TextRun({ text: plan.repositoryLink || 'No especificado' }),
      ],
      spacing: { after: 240 },
    }),
    sectionTitle('1. ALCANCE'),
    ...plan.huList.flatMap(huScope),
    sectionTitle('2. Fuera de Alcance'),
    body(plan.outOfScope || 'No especificado'),
    sectionTitle('3. Estrategia'),
    body(plan.strategy || 'No especificada'),
    sectionTitle('4. Casos de Prueba'),
    ...plan.huList.flatMap(huCases),
    sectionTitle('5. Limitaciones'),
    body(plan.limitations || 'No especificadas'),
    sectionTitle('6. Supuestos'),
    body(plan.assumptions || 'No especificados'),
    sectionTitle('7. Equipo de trabajo'),
    teamTable(plan.team),
  ];
}

const sectionTitle = (text: string): Paragraph =>
  new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { after: 240, before: 400 } });

const body = (text: string): Paragraph =>
  new Paragraph({
    children: [new TextRun({ text })],
    spacing: { after: 240, before: 0, line: 360, lineRule: 'auto' },
    alignment: AlignmentType.LEFT,
    indent: { left: 0, right: 0, firstLine: 0, hanging: 0 },
    style: 'Normal',
  });

const huScope = (hu: HUData): Paragraph[] => [
  new Paragraph({ children: [new TextRun({ text: `HU ${hu.id}`, bold: true })], spacing: { after: 120 } }),
  body(hu.generatedScope || 'No se generó alcance para esta HU.'),
];

/** Escenarios de la HU: solo sus nombres. */
function huCases(hu: HUData): Paragraph[] {
  const title = new Paragraph({
    text: `ID ${hu.id}: ${hu.title}`,
    heading: HeadingLevel.HEADING_3,
    spacing: { after: 120, before: 200 },
  });
  if (!hu.detailedTestCases?.length) {
    const text = 'No hay casos de prueba para esta HU.';
    return [title, new Paragraph({ text, spacing: { after: 120 }, indent: { firstLine: INCH / 4 } })];
  }
  return [
    title,
    ...hu.detailedTestCases.map(
      (tc) => new Paragraph({ text: tc.title, bullet: { level: 0 }, spacing: { after: 120 } }),
    ),
  ];
}

/** Una fila por línea con formato "Rol - Empresa: Nombre". */
function teamTable(team: string): Table {
  const header = new TableRow({
    children: ['Rol', 'Nombre', 'Responsabilidades'].map(
      (text, i) =>
        new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text, bold: true })], alignment: AlignmentType.CENTER })],
          width: { size: TEAM_COLUMNS[i], type: WidthType.PERCENTAGE },
          shading: { fill: HEADER_FILL },
        }),
    ),
  });
  const members = (team || '').split('\n').filter((line) => line.trim());
  const rows = members.length
    ? members
        .map(splitMember)
        .filter(([role]) => role)
        .map((member) => teamRow([...member, ''], true))
    : [teamRow(['No especificado', '', ''], false)];
  return new Table({ rows: [header, ...rows], width: { size: 100, type: WidthType.PERCENTAGE } });
}

function splitMember(line: string): [role: string, name: string] {
  const colon = line.indexOf(':');
  return colon === -1 ? [line.trim(), ''] : [line.substring(0, colon).trim(), line.substring(colon + 1).trim()];
}

function teamRow(texts: string[], spaced: boolean): TableRow {
  return new TableRow({
    children: texts.map(
      (text, i) =>
        new TableCell({
          children: [
            new Paragraph({
              children: [new TextRun({ text })],
              alignment: AlignmentType.LEFT,
              ...(spaced && { spacing: { line: 240 } }),
            }),
          ],
          width: { size: TEAM_COLUMNS[i], type: WidthType.PERCENTAGE },
          ...(spaced && { margins: { top: 100, bottom: 100, left: 100, right: 100 } }),
        }),
    ),
  });
}
