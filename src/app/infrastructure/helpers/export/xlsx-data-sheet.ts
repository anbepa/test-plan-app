import type * as ExcelJS from 'exceljs';
import type { AssetEvidence } from '@domain/models/hu-data.model';
import { type TableCellView, columnWidths, tableView } from '@shared/utils/table-view';
import { ALL_BORDERS, argb } from './xlsx-styles';

const SHEET_PREFIX = 'Datos ';
const PX_PER_CHAR = 7;
const HEADER_FILL = '#F1F5F9';

/** Agrega una hoja con la tabla de la evidencia, con el formato con el que se cargó. Devuelve su nombre. */
export function addDataSheet(workbook: ExcelJS.Workbook, evidence: AssetEvidence): string {
  const number = workbook.worksheets.filter(({ name }) => name.startsWith(SHEET_PREFIX)).length + 1;
  const sheet = workbook.addWorksheet(`${SHEET_PREFIX}${number}`, {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const hasHeader = evidence.csvConfig?.hasHeader ?? true;
  const cellsOf = tableView(evidence);

  columnWidths(evidence).forEach((px, column) => (sheet.getColumn(column + 1).width = px / PX_PER_CHAR));
  evidence.tabularData?.forEach((_, row) => {
    for (const cell of cellsOf(row)) paintCell(sheet, row + 1, cell, hasHeader && row === 0);
  });
  for (const { row, column, rows, columns } of evidence.tableFormat?.merges ?? []) {
    sheet.mergeCells(row + 1, column + 1, row + rows, column + columns);
  }
  return sheet.name;
}

function paintCell(sheet: ExcelJS.Worksheet, row: number, cell: TableCellView, isHeader: boolean): void {
  const { style } = cell;
  const fill = style.fill ?? (isHeader ? HEADER_FILL : undefined);
  for (let column = cell.column + 1; column <= cell.column + cell.colSpan; column++) {
    const target = sheet.getCell(row, column);
    target.border = ALL_BORDERS;
    if (fill) target.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(fill) } };
  }
  const target = sheet.getCell(row, cell.column + 1);
  target.value = cell.text || null;
  target.font = {
    bold: style.bold ?? isHeader,
    italic: style.italic,
    underline: style.underline,
    size: style.size ?? 11,
    color: { argb: argb(style.color ?? '#000000') },
  };
  target.alignment = { horizontal: style.align, vertical: 'middle' };
}
