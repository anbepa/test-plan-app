import * as ExcelJS from 'exceljs';
import type { Cell, CellValue, Worksheet } from 'exceljs';
import JSZip from 'jszip';
import { format as formatValue } from 'numfmt';
import type { TableCellStyle, TableFormat, TableMerge } from '@domain/models/hu-data.model';
import { type ExcelColor, resolveColor, themeColors, tinted } from './excel-colors';

export interface ExcelTable {
  data: string[][];
  format: TableFormat;
  /** Filas o columnas que no se cargaron por ser demasiadas. */
  isTruncated: boolean;
}

export interface ExcelFile {
  /** Hojas visibles que tienen algo escrito. */
  sheets: string[];
  read(sheet: string): ExcelTable;
}

/** Límites de una evidencia: la tabla se guarda completa con la ejecución. */
export const MAX_ROWS = 1000;
export const MAX_COLUMNS = 60;
/** Ancho de columna de Excel, en caracteres, y su equivalente en píxeles. */
const DEFAULT_WIDTH = 8.43;
const PX_PER_CHAR = 7;
const WIDTH_PADDING_PX = 5;
/** Fecha corta de Excel: se muestra según la región del equipo, no como está escrita. */
const REGIONAL_DATE = 'mm-dd-yy';
const MS_PER_DAY = 86_400_000;
const EXCEL_EPOCH_DAYS = 25_569;

/** Abre un .xlsx. Este archivo se importa bajo demanda: ExcelJS pesa y solo hace falta al cargar un Excel. */
export async function openExcel(content: ArrayBuffer): Promise<ExcelFile> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await readable(content), { ignoreNodes: ['drawing', 'picture'] });
  const theme = themeColors(workbook);
  const sheets = workbook.worksheets.filter((sheet) => (sheet.state ?? 'visible') === 'visible' && hasText(sheet));
  return {
    sheets: sheets.map((sheet) => sheet.name),
    read: (name) =>
      readSheet(
        sheets.find((sheet) => sheet.name === name)!,
        theme,
      ),
  };
}

/**
 * El libro sin lo que hace fallar a ExcelJS en archivos de otros programas: los gráficos e imágenes,
 * que aquí no se muestran, y las rutas absolutas hacia las tablas.
 */
async function readable(content: ArrayBuffer): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(content);
  Object.keys(zip.files)
    .filter((path) => /^xl\/(drawings\/(_rels\/)?drawing|charts\/|media\/)/.test(path))
    .forEach((path) => zip.remove(path));
  for (const links of zip.file(/^xl\/worksheets\/_rels\//)) {
    zip.file(links.name, (await links.async('string')).replace(/Target="\/xl\//g, 'Target="../'));
  }
  return zip.generateAsync({ type: 'arraybuffer' });
}

function hasText(sheet: Worksheet): boolean {
  let found = false;
  sheet.eachRow((row) => row.eachCell((cell) => (found ||= cellText(cell) !== '')));
  return found;
}

function readSheet(sheet: Worksheet, theme: string[]): ExcelTable {
  const area = usedArea(sheet);
  const rows = area.rows.slice(0, MAX_ROWS);
  const columns = area.columns.slice(0, MAX_COLUMNS);
  const styles: TableCellStyle[] = [{}];
  const known = new Map([['{}', 0]]);
  const styleIndex = (style: TableCellStyle): number => {
    const key = JSON.stringify(style);
    if (!known.has(key)) known.set(key, styles.push(style) - 1);
    return known.get(key)!;
  };
  const tableStyle = designOf(sheet, theme);
  const cellsOf = (row: number) => columns.map((column) => sheet.getCell(row, column));
  const covered = (cell: Cell) => cell.isMerged && cell.master !== cell;

  return {
    data: rows.map((row) => cellsOf(row).map((cell) => (covered(cell) ? '' : cellText(cell)))),
    format: {
      columnWidths: columns.map((column) => {
        const chars = sheet.getColumn(column).width ?? sheet.properties.defaultColWidth ?? DEFAULT_WIDTH;
        return Math.round(chars * PX_PER_CHAR + WIDTH_PADDING_PX);
      }),
      styles,
      cells: rows.map((row) =>
        cellsOf(row).map((cell) => styleIndex({ ...tableStyle(row, +cell.col), ...cellStyle(cell.master, theme) })),
      ),
      merges: mergesOf(sheet, rows, columns),
    },
    isTruncated: rows.length < area.rows.length || columns.length < area.columns.length,
  };
}

/** Filas y columnas visibles, desde la primera hasta la última celda con texto. */
function usedArea(sheet: Worksheet): { rows: number[]; columns: number[] } {
  const range = { top: Infinity, bottom: 0, left: Infinity, right: 0 };
  sheet.eachRow((row, r) =>
    row.eachCell((cell, c) => {
      if (cellText(cell) === '') return;
      range.top = Math.min(range.top, r);
      range.bottom = Math.max(range.bottom, r);
      range.left = Math.min(range.left, c);
      range.right = Math.max(range.right, c);
    }),
  );
  const between = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return {
    rows: between(range.top, range.bottom).filter((row) => !sheet.getRow(row).hidden),
    columns: between(range.left, range.right).filter((column) => !sheet.getColumn(column).hidden),
  };
}

// ── Texto ──

/** Texto de la celda como lo muestra Excel, con su formato de número o fecha. */
function cellText(cell: Cell): string {
  const value = plainValue(cell.value);
  if (value === null) return '';
  if (typeof value === 'string' && !cell.numFmt?.includes('@')) return value;
  const locale = navigator.language;
  const isRegional = cell.numFmt === REGIONAL_DATE && !locale.startsWith('en');
  const pattern = cell.numFmt || (cell.value instanceof Date ? REGIONAL_DATE : 'General');
  return formatValue(isRegional ? 'dd/mm/yyyy' : pattern, value, { locale, throws: false }).trim();
}

/** Valor sin envoltorios: resultado de la fórmula, texto del enlace o texto con varios estilos. */
function plainValue(value: CellValue | undefined): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime() / MS_PER_DAY + EXCEL_EPOCH_DAYS;
  if (typeof value !== 'object') return value;
  if ('richText' in value) return value.richText.map(({ text }) => text).join('');
  if ('error' in value) return value.error;
  if ('text' in value) return plainValue(value.text as CellValue);
  // Una fórmula que el programa de origen no calculó se muestra tal cual, para que no parezca vacía.
  const { result, formula } = value as { result?: CellValue; formula?: string };
  return plainValue(result) ?? (formula ? `=${formula}` : null);
}

// ── Estilo ──

function cellStyle(cell: Cell, theme: string[]): TableCellStyle {
  const { fill, font, alignment } = cell;
  const style: TableCellStyle = {};
  if (fill?.type === 'pattern' && fill.pattern !== 'none') {
    style.fill = resolveColor(fill.fgColor as ExcelColor, theme);
  } else if (fill?.type === 'gradient') {
    style.fill = resolveColor(fill.stops[0]?.color as ExcelColor, theme);
  }
  const color = resolveColor(font?.color as ExcelColor, theme);
  if (color && color !== '#000000') style.color = color;
  if (font?.bold) style.bold = true;
  if (font?.italic) style.italic = true;
  if (font?.underline && font.underline !== 'none') style.underline = true;
  if (font?.size) style.size = font.size;
  const chosen = alignment?.horizontal as string | undefined;
  const align = chosen && chosen !== 'general' ? chosen : defaultAlign(cell);
  if (align === 'left' || align === 'center' || align === 'right') style.align = align;
  if (align === 'centerContinuous') style.align = 'center';
  if (!style.fill) delete style.fill;
  return style;
}

/** Sin alineación definida, Excel pone los números y las fechas a la derecha. */
function defaultAlign(cell: Cell): 'center' | 'right' | undefined {
  const value = plainValue(cell.value);
  if (typeof value === 'number') return 'right';
  return typeof value === 'boolean' ? 'center' : undefined;
}

interface TableModel {
  tableRef: string;
  headerRow?: boolean;
  style?: { theme?: string; showRowStripes?: boolean };
}

/** Estilo de "Dar formato como tabla": Excel lo dibuja encima y no lo guarda en las celdas. */
function designOf(sheet: Worksheet, theme: string[]): (row: number, column: number) => TableCellStyle {
  const tables = (sheet.model as unknown as { tables?: TableModel[] }).tables ?? [];
  const areas = tables.map(({ tableRef, headerRow, style }) => {
    const [from, to = from] = tableRef.split(':').map((address) => sheet.getCell(address));
    const [, kind, number] = /TableStyle(Light|Medium|Dark)(\d+)/.exec(style?.theme ?? '') ?? [];
    const accent = kind ? theme[((+number - 1) % 7) + 3] : undefined;
    const base = kind && (+number - 1) % 7 === 0 ? theme[1] : accent;
    return { top: +from.row, bottom: +to.row, left: +from.col, right: +to.col, headerRow, style, kind, base };
  });
  return (row, column) => {
    const table = areas.find((t) => row >= t.top && row <= t.bottom && column >= t.left && column <= t.right);
    if (!table?.base) return {};
    if (table.headerRow !== false && row === table.top) {
      return table.kind === 'Light' ? { bold: true } : { fill: `#${table.base}`, color: '#FFFFFF', bold: true };
    }
    const isStriped = table.style?.showRowStripes && (row - table.top) % 2 === 1;
    return isStriped ? { fill: tinted(table.base, 0.8) } : {};
  };
}

function mergesOf(sheet: Worksheet, rows: number[], columns: number[]): TableMerge[] {
  const between = (numbers: number[], from: number, to: number) => numbers.filter((n) => n >= from && n <= to);
  return (sheet.model.merges ?? []).flatMap((range) => {
    const [from, to] = range.split(':').map((address) => sheet.getCell(address));
    const inRows = between(rows, +from.row, +to.row);
    const inColumns = between(columns, +from.col, +to.col);
    if (inRows.length * inColumns.length <= 1) return [];
    return [
      {
        row: rows.indexOf(inRows[0]),
        column: columns.indexOf(inColumns[0]),
        rows: inRows.length,
        columns: inColumns.length,
      },
    ];
  });
}
