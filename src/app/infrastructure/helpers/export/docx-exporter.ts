import { Document, Packer, type Paragraph, type Table } from 'docx';
import { saveAs } from 'file-saver';
import type { HUData, PlanExecution } from '@domain/models/hu-data.model';
import type { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { buildEvidenceGrid } from './docx-evidence';
import { cover, emptyEvidence, expectedResult, scenarioTitle, stepRow, stepsTable } from './docx-parts';
import {
  configuredGrid,
  forEachScenario,
  loadedEvidences,
  stepHeading,
  stepsToRender,
  type ProgressFn,
} from './execution-steps';
import { escapeFilename } from './export-utils';

const PAGE_SIZE_TWIP = 31675; // Página cuadrada de 55.8 cm
const NO_CASES = 'No hay casos de prueba para exportar';

function toBlob(children: (Paragraph | Table)[]): Promise<Blob> {
  const size = { width: PAGE_SIZE_TWIP, height: PAGE_SIZE_TWIP };
  return Packer.toBlob(new Document({ sections: [{ properties: { page: { size } }, children }] }));
}

/**
 * Exporta una HU como matriz de evidencias en formato DOCX: una página por escenario con una tabla
 * de dos columnas (paso y espacio para su evidencia).
 */
export async function exportToDOCX(hu: HUData): Promise<void> {
  if (!hu.detailedTestCases || hu.detailedTestCases.length === 0) throw new Error(NO_CASES);

  const children = cover(hu.title, 'Matriz de Escenarios de Prueba', hu.detailedTestCases, 'Scenario');
  hu.detailedTestCases.forEach((testCase, index) => {
    const steps = testCase.steps?.length ? testCase.steps : [{ numero_paso: 1, accion: '' }];
    children.push(
      scenarioTitle(testCase.title, index, 'Scenario'),
      stepsTable(steps.map((step, i) => stepRow(stepHeading(step, i), emptyEvidence()))),
      expectedResult(testCase.expectedResults),
    );
  });

  saveAs(await toBlob(children), escapeFilename(`Matriz - ${hu.title}.docx`));
}

/**
 * Exporta una ejecución del plan con sus evidencias, con el mismo formato que `exportToDOCX`.
 */
export async function exportExecutionToDOCX(
  storageService: ExecutionStorageService,
  execution: PlanExecution,
  hu: HUData | null,
  onProgress?: ProgressFn,
  returnBlob = false,
): Promise<void | Blob> {
  if (!execution.testCases || execution.testCases.length === 0) throw new Error(NO_CASES);

  const title = hu?.title || execution.huTitle;
  const children = cover(title, 'Reporte de Ejecución de Pruebas', execution.testCases, 'Exec_Scenario');
  await forEachScenario(storageService, execution, onProgress, (testCase, index) => {
    const rows = stepsToRender(testCase).map((step, i) => {
      const { cols, rows: gridRows } = configuredGrid(step);
      const content = buildEvidenceGrid(loadedEvidences(storageService, step), cols, gridRows, step.notes);
      return stepRow(stepHeading(step, i), content, cols > 1 || gridRows > 1);
    });
    children.push(
      scenarioTitle(testCase.title, index, 'Exec_Scenario'),
      stepsTable(rows),
      expectedResult(testCase.expectedResults),
    );
  });

  const blob = await toBlob(children);
  if (returnBlob) return blob;
  saveAs(blob, escapeFilename(`Ejecución - ${title}.docx`));
}
