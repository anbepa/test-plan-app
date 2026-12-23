import * as ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import type { HUData, PlanExecution } from '@domain/models/hu-data.model';
import type { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import {
  configuredGrid,
  forEachScenario,
  loadedEvidences,
  stepHeading,
  stepsToRender,
  type ExecutionStep,
  type ProgressFn,
} from './execution-steps';
import { escapeFilename } from './export-utils';
import { addEvidenceRows, addPlaceholderRow, evidenceSheet, type EvidenceSheet } from './xlsx-evidence';
import { ALL_BORDERS, BLUE, styleHeader } from './xlsx-styles';

/**
 * Exporta una ejecución del plan con evidencias en formato XLSX (Excel).
 *
 * Requisito clave: NO se ajusta la imagen al tamaño de la celda; es la CELDA la
 * que se ajusta al tamaño con el que entra la imagen. Para lograrlo, cada imagen
 * ocupa su propia fila cuya altura se fija según el alto (escalado) de la imagen,
 * y el ancho de la columna "Evidencias" se amplía al ancho de la imagen más ancha.
 * La imagen se ancla con su tamaño real en píxeles (`ext`), por lo que no se
 * deforma. La columna "Paso a paso" se combina verticalmente sobre las filas de
 * evidencia del mismo paso.
 *
 * Replica la información de exportExecutionToDOCX/PDF (título HU, tabla de
 * escenarios y, por escenario, tabla "Paso a paso | Evidencias").
 */
export async function exportExecutionToXLSX(
  storageService: ExecutionStorageService,
  execution: PlanExecution,
  hu: HUData | null,
  onProgress?: ProgressFn,
  returnBlob = false,
): Promise<void | Blob> {
  if (!execution || !execution.testCases || execution.testCases.length === 0) {
    throw new Error('No hay casos de prueba para exportar');
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Test Plan App';
  workbook.created = new Date();
  const huTitle = hu?.title || execution.huTitle;
  addSummary(workbook, huTitle, execution);

  await forEachScenario(storageService, execution, onProgress, (testCase, index) => {
    const title = `${index + 1}. ${testCase.title || `Escenario ${index + 1}`}`;
    const steps = stepsToRender(testCase);
    const cols = Math.max(1, ...steps.map((step) => configuredGrid(step).cols));
    const view = evidenceSheet(workbook, addSheet(workbook, sheetName(title)), cols);

    addScenarioHeader(view, title);
    steps.forEach((step, i) => addStep(view, storageService, step, stepHeading(step, i)));
    addExpectedResult(view.sheet, testCase.expectedResults);
  });

  const blob = new Blob([await workbook.xlsx.writeBuffer()], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  if (returnBlob) return blob;
  saveAs(blob, escapeFilename(`Ejecución - ${huTitle}.xlsx`));
}

function addSheet(workbook: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  return workbook.addWorksheet(name, {
    views: [{ showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
}

/** Nombre de hoja válido en Excel: sin caracteres reservados y con 31 como máximo. */
const sheetName = (title: string): string => title.replace(/[\\/?*[\]:]/g, '-').substring(0, 31);

/** Primera hoja: nombre de la HU y lista de escenarios. */
function addSummary(workbook: ExcelJS.Workbook, huTitle: string, execution: PlanExecution): void {
  const sheet = addSheet(workbook, 'Escenarios');
  sheet.columns = [{ width: 8 }, { width: 90 }];

  const addTitle = (text: string, size: number): ExcelJS.Row => {
    const row = sheet.addRow([text]);
    row.font = { bold: true, size };
    sheet.mergeCells(row.number, 1, row.number, 2);
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    return row;
  };
  addTitle(`Nombre de hu: ${huTitle}`, 16).height = 26;
  addTitle('Reporte de Ejecución de Pruebas', 13);
  sheet.addRow([]);

  sheet.addRow(['N°', 'Escenario de Prueba']).eachCell(styleHeader);
  execution.testCases.forEach((tc, idx) => {
    const row = sheet.addRow([idx + 1, tc.title || `Escenario ${idx + 1}`]);
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    row.eachCell((cell) => (cell.border = ALL_BORDERS));
  });
}

/** Título del escenario y encabezado "Paso a paso | Evidencias", que cubren todo el ancho. */
function addScenarioHeader({ sheet, cols, lastCol }: EvidenceSheet, title: string): void {
  const titleRow = sheet.addRow([title]);
  titleRow.font = { bold: true, size: 14, color: { argb: BLUE } };
  sheet.mergeCells(titleRow.number, 1, titleRow.number, lastCol);
  titleRow.getCell(1).alignment = { vertical: 'middle', wrapText: true };
  titleRow.height = 22;
  sheet.addRow([]);

  const headRow = sheet.addRow(['Paso a paso', 'Evidencias']);
  if (cols > 1) sheet.mergeCells(headRow.number, 2, headRow.number, lastCol);
  for (let col = 1; col <= lastCol; col++) styleHeader(headRow.getCell(col));
  headRow.height = 20;
}

function addStep(view: EvidenceSheet, storage: ExecutionStorageService, step: ExecutionStep, heading: string): void {
  const { sheet, lastCol } = view;
  const images = loadedEvidences(storage, step).filter(
    (ev) => ev.type !== 'csv' && typeof ev.base64Data === 'string' && ev.base64Data,
  );
  const firstRow = sheet.rowCount + 1;

  if (images.length === 0) {
    addPlaceholderRow(view, heading);
  } else {
    addEvidenceRows(view, images, configuredGrid(step));
    // "Paso a paso" ocupa todas las filas de evidencia del paso.
    if (sheet.rowCount > firstRow) sheet.mergeCells(firstRow, 1, sheet.rowCount, 1);
    const cell = sheet.getCell(firstRow, 1);
    cell.value = heading;
    cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
    cell.border = ALL_BORDERS;
  }

  if (step.notes?.trim()) {
    const row = sheet.addRow([`Nota: ${step.notes.trim()}`]);
    sheet.mergeCells(row.number, 1, row.number, lastCol);
    row.getCell(1).font = { italic: true, color: { argb: 'FF555555' } };
    row.getCell(1).alignment = { vertical: 'top', wrapText: true };
    row.getCell(1).border = ALL_BORDERS;
  }
}

function addExpectedResult(sheet: ExcelJS.Worksheet, expectedResults: string | undefined): void {
  sheet.addRow([]);
  const row = sheet.addRow([`Resultado Esperado: ${expectedResults || 'N/A'}`]);
  row.getCell(1).font = { bold: true };
  sheet.mergeCells(row.number, 1, row.number, 2);
  row.getCell(1).alignment = { vertical: 'top', wrapText: true };
}
