import type * as ExcelJS from 'exceljs';

export const BLUE = 'FF2E74B5';

/** Color de Excel (con opacidad) a partir de uno hexadecimal: "#2E74B5" → "FF2E74B5". */
export const argb = (hex: string): string => `FF${hex.slice(1).toUpperCase()}`;

const thin = { style: 'thin' as const, color: { argb: 'FF9AA5B1' } };
export const ALL_BORDERS = { top: thin, bottom: thin, left: thin, right: thin };

/** Celda de encabezado: texto blanco sobre azul. */
export function styleHeader(cell: ExcelJS.Cell): void {
  cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } };
  cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  cell.border = ALL_BORDERS;
}
