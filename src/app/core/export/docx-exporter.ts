import {
  AlignmentType,
  Document,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  TableLayoutType,
  InternalHyperlink,
  HeadingLevel,
  BookmarkStart,
  BookmarkEnd,
} from 'docx';
import { saveAs } from 'file-saver';
import type { HUData, PlanExecution } from '@shared/models/hu-data.model';
import type { ExecutionStorageService } from '../database/execution-storage.service';
import { buildEvidenceGrid } from './docx-evidence';
import { EVIDENCE_PLACEHOLDER } from './export-image.utils';
import { escapeFilename } from './export-utils';

const CUSTOM_PAGE_SIZE_TWIP = 31675; // 55.8 cm

/**
 * Exporta una HU como matriz de evidencias en formato DOCX
 * Reglas:
 * - Página personalizada: 55.8cm x 55.8cm
 * - 1 página por test case
 * - Título por página: "N. <escenario>"
 * - Tabla de 2 columnas con tantas filas como pasos
 *   - Columna 1: número de paso
 *   - Columna 2: espacio de evidencias
 */
export async function exportToDOCX(hu: HUData): Promise<void> {
  if (!hu.detailedTestCases || hu.detailedTestCases.length === 0) {
    throw new Error('No hay casos de prueba para exportar');
  }

  const children: Array<Paragraph | Table> = [];

  // --- PRIMERA PÁGINA: TABLA DE ESCENARIOS (Normas APA) ---
  children.push(
    new Paragraph({
      text: `Nombre de hu: ${hu.title}`,
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 400 },
    }),
  );

  children.push(
    new Paragraph({
      text: 'Matriz de Escenarios de Prueba',
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.CENTER,
      spacing: { after: 400 },
    }),
  );

  const scenariosHeader = new TableRow({
    children: [
      new TableCell({
        children: [
          new Paragraph({ children: [new TextRun({ text: 'N°', bold: true })], alignment: AlignmentType.CENTER }),
        ],
      }),
      new TableCell({
        children: [
          new Paragraph({
            children: [new TextRun({ text: 'Escenario de Prueba', bold: true })],
            alignment: AlignmentType.CENTER,
          }),
        ],
      }),
    ],
  });

  const scenariosRows = hu.detailedTestCases.map((tc, idx) => {
    const scenarioId = `Scenario_${idx + 1}`;
    return new TableRow({
      children: [
        new TableCell({
          children: [new Paragraph({ text: `${idx + 1}`, alignment: AlignmentType.CENTER })],
        }),
        new TableCell({
          children: [
            new Paragraph({
              children: [
                new InternalHyperlink({
                  children: [
                    new TextRun({
                      text: tc.title || `Escenario ${idx + 1}`,
                      color: '2E74B5',
                      bold: true,
                    }),
                  ],
                  anchor: scenarioId,
                }),
              ],
            }),
          ],
        }),
      ],
    });
  });

  children.push(
    new Table({
      layout: TableLayoutType.AUTOFIT,
      alignment: AlignmentType.CENTER,
      rows: [scenariosHeader, ...scenariosRows],
    }),
  );

  // --- CONTENIDO DE ESCENARIOS ---
  hu.detailedTestCases.forEach((testCase, index) => {
    const scenarioNumber = index + 1;
    const scenarioId = `Scenario_${scenarioNumber}`;
    const scenarioTitle = testCase.title?.trim()
      ? `${scenarioNumber}. ${testCase.title.trim()}`
      : `${scenarioNumber}. Escenario ${scenarioNumber}`;

    children.push(
      new Paragraph({
        children: [
          new BookmarkStart(scenarioId, index),
          new TextRun({
            text: scenarioTitle,
            color: '2E74B5',
            bold: true,
          }),
          new BookmarkEnd(index),
        ],
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: true,
        spacing: { after: 240 },
      }),
    );

    const validSteps = Array.isArray(testCase.steps) ? testCase.steps : [];

    const stepRows = (validSteps.length > 0 ? validSteps : [{ numero_paso: 1, accion: '' }]).map((step, stepIndex) => {
      const stepNumber = step?.numero_paso ?? stepIndex + 1;
      const stepAction = step?.accion?.trim() || `Paso ${stepNumber}`;
      return new TableRow({
        children: [
          new TableCell({
            width: { size: 25, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({
                text: `${stepNumber}. ${stepAction}`,
                alignment: AlignmentType.LEFT,
              }),
            ],
          }),
          new TableCell({
            width: { size: 75, type: WidthType.PERCENTAGE },
            children: [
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
              new Paragraph(''),
            ],
          }),
        ],
      });
    });

    const headerRow = new TableRow({
      children: [
        new TableCell({
          width: { size: 25, type: WidthType.PERCENTAGE },
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [
                new TextRun({
                  text: 'Paso a paso',
                  bold: true,
                  underline: {},
                }),
              ],
            }),
          ],
        }),
        new TableCell({
          width: { size: 75, type: WidthType.PERCENTAGE },
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [
                new TextRun({
                  text: 'Evidencias',
                  bold: true,
                  underline: {},
                }),
              ],
            }),
          ],
        }),
      ],
    });

    const rows = [headerRow, ...stepRows];

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows,
      }),
    );

    children.push(
      new Paragraph({
        spacing: { before: 200, after: 200 },
        children: [
          new TextRun({ text: 'Resultado Esperado: ', bold: true }),
          new TextRun({ text: testCase.expectedResults || 'N/A' }),
        ],
      }),
    );
  });

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: CUSTOM_PAGE_SIZE_TWIP,
              height: CUSTOM_PAGE_SIZE_TWIP,
            },
          },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const filename = escapeFilename(`Matriz - ${hu.title}.docx`);
  saveAs(blob, filename);
}

/**
 * Exporta una ejecución del plan con evidencias en formato DOCX.
 * Mismo formato que exportToDOCX: página 55.8cm, tabla 25/75%, 1 página por escenario.
 * La columna de evidencias contiene las imágenes reales subidas por el usuario.
 */
export async function exportExecutionToDOCX(
  storageService: ExecutionStorageService,
  execution: PlanExecution,
  hu: HUData | null,
  onProgress?: (current: number, total: number) => void,
  returnBlob = false,
): Promise<void | Blob> {
  if (!execution.testCases || execution.testCases.length === 0) {
    throw new Error('No hay casos de prueba para exportar');
  }

  // Asegurar que el índice de Storage esté construido UNA sola vez antes del loop
  await storageService.buildStorageIndex();
  const total = execution.testCases.length;

  const children: Array<Paragraph | Table> = [];

  // --- PRIMERA PÁGINA: TABLA DE ESCENARIOS (Normas APA) ---
  children.push(
    new Paragraph({
      text: `Nombre de hu: ${hu?.title || execution.huTitle}`,
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.CENTER,
      spacing: { after: 400 },
    }),
  );

  children.push(
    new Paragraph({
      text: 'Reporte de Ejecución de Pruebas',
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.CENTER,
      spacing: { after: 400 },
    }),
  );

  const scenariosHeader = new TableRow({
    children: [
      new TableCell({
        children: [
          new Paragraph({ children: [new TextRun({ text: 'N°', bold: true })], alignment: AlignmentType.CENTER }),
        ],
      }),
      new TableCell({
        children: [
          new Paragraph({
            children: [new TextRun({ text: 'Escenario de Prueba', bold: true })],
            alignment: AlignmentType.CENTER,
          }),
        ],
      }),
    ],
  });

  const scenariosRows = execution.testCases.map((tc, idx) => {
    const scenarioId = `Exec_Scenario_${idx + 1}`;
    return new TableRow({
      children: [
        new TableCell({
          children: [new Paragraph({ text: `${idx + 1}`, alignment: AlignmentType.CENTER })],
        }),
        new TableCell({
          children: [
            new Paragraph({
              children: [
                new InternalHyperlink({
                  children: [
                    new TextRun({
                      text: tc.title || `Escenario ${idx + 1}`,
                      color: '2E74B5',
                      bold: true,
                    }),
                  ],
                  anchor: scenarioId,
                }),
              ],
            }),
          ],
        }),
      ],
    });
  });

  children.push(
    new Table({
      layout: TableLayoutType.AUTOFIT,
      alignment: AlignmentType.CENTER,
      rows: [scenariosHeader, ...scenariosRows],
    }),
  );

  // --- CONTENIDO DE ESCENARIOS ---
  for (let index = 0; index < execution.testCases.length; index++) {
    const testCase = execution.testCases[index];
    const scenarioNumber = index + 1;
    const scenarioId = `Exec_Scenario_${scenarioNumber}`;
    const scenarioTitle = testCase.title?.trim()
      ? `${scenarioNumber}. ${testCase.title.trim()}`
      : `${scenarioNumber}. Escenario ${scenarioNumber}`;

    // ── Opción B: hidratar solo las evidencias de este test-case ──
    const allStepEvidences = testCase.steps.flatMap((s) => s.evidences || []);
    if (allStepEvidences.length > 0) {
      await storageService.hydrateStepEvidence(allStepEvidences);
    }

    // Reportar progreso al componente
    onProgress?.(index + 1, total);

    children.push(
      new Paragraph({
        children: [
          new BookmarkStart(scenarioId, index),
          new TextRun({
            text: scenarioTitle,
            color: '2E74B5',
            bold: true,
          }),
          new BookmarkEnd(index),
        ],
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: true,
        spacing: { after: 240 },
      }),
    );

    const validSteps = Array.isArray(testCase.steps) ? testCase.steps : [];
    const stepsToRender =
      validSteps.length > 0
        ? validSteps
        : [{ numero_paso: 1, accion: '', status: 'pending' as const, stepId: '', evidences: [], notes: '' }];

    const stepRows = stepsToRender.flatMap((step, stepIndex) => {
      const stepNumber = step.numero_paso ?? stepIndex + 1;
      const stepAction = step.accion?.trim() || `Paso ${stepNumber}`;

      const cols = Math.max(1, Number(step.evidenceColumns) || 1);
      const rows = Math.max(1, Number(step.evidenceRows) || 1);
      const isGrid = cols > 1 || rows > 1;

      // Leer evidencias desde caché (ya hidratadas arriba)
      const hydratedEvidences = (step.evidences || []).map((ev) => {
        const cached = storageService.getCachedImage(ev.id);
        return cached ? { ...ev, base64Data: cached.base64Data } : ev;
      });

      const mainRow = new TableRow({
        children: [
          new TableCell({
            width: { size: 25, type: WidthType.PERCENTAGE },
            children: [
              new Paragraph({
                text: `${stepNumber}. ${stepAction}`,
                alignment: AlignmentType.LEFT,
              }),
            ],
          }),
          new TableCell({
            width: { size: 75, type: WidthType.PERCENTAGE },
            margins: isGrid ? { top: 0, bottom: 0, left: 0, right: 0 } : undefined,
            children: buildEvidenceGrid(hydratedEvidences, cols, rows, step.notes),
          }),
        ],
      });

      return [mainRow];
    });

    // Encabezado de tabla — idéntico a exportToDOCX
    const headerRow = new TableRow({
      children: [
        new TableCell({
          width: { size: 25, type: WidthType.PERCENTAGE },
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text: 'Paso a paso', bold: true, underline: {} })],
            }),
          ],
        }),
        new TableCell({
          width: { size: 75, type: WidthType.PERCENTAGE },
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text: 'Evidencias', bold: true, underline: {} })],
            }),
          ],
        }),
      ],
    });

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [headerRow, ...stepRows],
      }),
    );

    children.push(
      new Paragraph({
        spacing: { before: 200, after: 200 },
        children: [
          new TextRun({ text: 'Resultado Esperado: ', bold: true }),
          new TextRun({ text: testCase.expectedResults || 'N/A' }),
        ],
      }),
    );
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: CUSTOM_PAGE_SIZE_TWIP,
              height: CUSTOM_PAGE_SIZE_TWIP,
            },
          },
        },
        children: children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const filename = escapeFilename(`Ejecución - ${hu?.title || execution.huTitle}.docx`);
  if (returnBlob) {
    return blob;
  }
  saveAs(blob, filename);
}
