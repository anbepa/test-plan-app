import type { AssetEvidence, TableCellStyle, TableMerge } from '@domain/models/hu-data.model';

/** Celda lista para dibujar. Las que quedan debajo de otra con la que están combinadas van vacías. */
export interface TableCellView {
  column: number;
  colSpan: number;
  text: string;
  style: TableCellStyle;
  /** Está combinada con la de arriba o con la de abajo: no lleva línea entre las dos. */
  joinsAbove: boolean;
  joinsBelow: boolean;
}

type Table = Pick<AssetEvidence, 'tabularData' | 'rowColors' | 'tableFormat'>;

const NO_STYLE: TableCellStyle = {};
const MIN_COLUMN_PX = 48;
const MAX_COLUMN_PX = 320;
const PX_PER_CHAR = 7;
const CELL_PADDING_PX = 16;

export function columnCount(rows: unknown[][]): number {
  return rows.reduce((most, row) => Math.max(most, row.length), 0);
}

/** Las celdas de cada fila, con los estilos y las combinaciones del Excel y el color que pintó el usuario. */
export function tableView({ tabularData: rows = [], rowColors, tableFormat }: Table): (row: number) => TableCellView[] {
  const columns = columnCount(rows);
  const mergesByRow = new Map<number, TableMerge[]>();
  for (const merge of tableFormat?.merges ?? []) {
    for (let row = merge.row; row < merge.row + merge.rows; row++) {
      mergesByRow.set(row, [...(mergesByRow.get(row) ?? []), merge]);
    }
  }
  return (row) => {
    const painted = rowColors?.[row];
    const fill = painted && painted !== 'transparent' ? painted : undefined;
    const cells: TableCellView[] = [];
    for (let column = 0; column < columns;) {
      const merge = mergesByRow.get(row)?.find((m) => column >= m.column && column < m.column + m.columns);
      const colSpan = merge?.columns ?? 1;
      const style = tableFormat?.styles[tableFormat.cells[row]?.[column] ?? 0] ?? NO_STYLE;
      cells.push({
        column,
        colSpan,
        text: String(rows[row]?.[column] ?? ''),
        style: fill ? { ...style, fill } : style,
        joinsAbove: !!merge && row > merge.row,
        joinsBelow: !!merge && row < merge.row + merge.rows - 1,
      });
      column += colSpan;
    }
    return cells;
  };
}

/** Ancho de cada columna en píxeles: el del Excel o, si no hay, el que pide su texto. */
export function columnWidths({ tabularData: rows = [], tableFormat }: Table): number[] {
  if (tableFormat) return tableFormat.columnWidths;
  return Array.from({ length: columnCount(rows) }, (_, column) => {
    const longest = rows.reduce((most, row) => Math.max(most, String(row[column] ?? '').length), 0);
    return Math.min(MAX_COLUMN_PX, Math.max(MIN_COLUMN_PX, longest * PX_PER_CHAR + CELL_PADDING_PX));
  });
}
