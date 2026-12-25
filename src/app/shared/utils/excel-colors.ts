import type { Color, Workbook } from 'exceljs';

/** Colores que ExcelJS entrega sin resolver: del tema del libro (con su tinte) o de la paleta antigua. */
export type ExcelColor = Partial<Color> & { tint?: number; indexed?: number };

/** Orden en que Excel numera los colores del tema. */
const THEME_ORDER = [
  'lt1',
  'dk1',
  'lt2',
  'dk2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
];
/** Tema "Office", el de los libros nuevos. */
const OFFICE_THEME = [
  'FFFFFF',
  '000000',
  'E7E6E6',
  '44546A',
  '4472C4',
  'ED7D31',
  'A5A5A5',
  'FFC000',
  '5B9BD5',
  '70AD47',
  '0563C1',
  '954F72',
];
/** Paleta de Excel 97, desde el índice 8. */
const PALETTE_START = 8;
const PALETTE = (
  '000000FFFFFFFF000000FF000000FFFFFF00FF00FF00FFFF800000008000000080808000800080008080C0C0C0808080' +
  '9999FF993366FFFFCCCCFFFF660066FF80800066CCCCCCFF000080FF00FFFFFF0000FFFF8000808000000080800000FF' +
  '00CCFFCCFFFFCCFFCCFFFF9999CCFFFF99CCCC99FFFFCC993366FF33CCCC99CC00FFCC00FF9900FF6600666699969696' +
  '003366339966003300333300993300993366333399333333'
).match(/.{6}/g)!;

/** Colores del tema del libro. ExcelJS guarda su XML pero no lo interpreta. */
export function themeColors(workbook: Workbook): string[] {
  const xml = Object.values((workbook as unknown as { _themes?: Record<string, string> })._themes ?? {})[0] ?? '';
  return THEME_ORDER.map((name, index) => {
    const [, color] =
      new RegExp(`<a:${name}>\\s*<a:\\w+ [^>]*?(?:lastClr|srgbClr val|val)="([0-9A-Fa-f]{6})"`).exec(xml) ?? [];
    return color?.toUpperCase() ?? OFFICE_THEME[index];
  });
}

/** Color en hexadecimal ("#1F4E78"), o `undefined` si la celda no lo define. */
export function resolveColor(color: ExcelColor | undefined, theme: string[]): string | undefined {
  if (!color) return undefined;
  const base =
    color.argb?.slice(-6) ??
    (color.theme !== undefined ? theme[color.theme] : undefined) ??
    (color.indexed !== undefined ? PALETTE[color.indexed - PALETTE_START] : undefined);
  return base && /^[0-9A-F]{6}$/i.test(base) ? tinted(base, color.tint ?? 0) : undefined;
}

/** El tinte aclara (positivo) u oscurece (negativo) el color, de -1 a 1. */
export function tinted(hex: string, tint: number): string {
  const channels = [0, 2, 4].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16);
    const mixed = tint < 0 ? value * (1 + tint) : value + (255 - value) * tint;
    return Math.round(mixed).toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`.toUpperCase();
}
