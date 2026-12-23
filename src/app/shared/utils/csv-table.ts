/** Lectura de un CSV de evidencia: detecta el separador, reconoce números y fechas, y les da formato. */
export type CsvCell = string | number | boolean | Date;

/** Separadores que se detectan; con igual cantidad gana el de más peso. */
const SEPARATOR_WEIGHT: Record<string, number> = { ',': 3, '\t': 2, ';': 1, '|': 0 };
const SAMPLE_CHARS = 1024;
/** Los números de una columna de fechas por encima de este valor son fechas de Excel. */
const EXCEL_SERIAL_MIN = 30_000;
const EXCEL_EPOCH_DAYS = 25_569;
const MS_PER_DAY = 86_400_000;
const CODE_HEADERS = ['account', 'product_id', 'id_reference', 'transactional_id'];
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** CSV → tabla de textos lista para mostrar y editar (la primera fila son los encabezados). */
export function readCsvTable(text: string): unknown[][] {
  const rows = parseCsv(text);
  const headers = (rows[0] ?? []).map((header) => String(header).toLowerCase());
  return rows.map((row, index) => (index === 0 ? row : row.map((cell, col) => formatCell(cell, headers[col] ?? ''))));
}

/** Filas del CSV; una celda vacía queda sin valor en su posición. */
export function parseCsv(source: string): CsvCell[][] {
  const declared = /^sep=(.)\r?\n/.exec(source);
  const text = (declared ? source.slice(declared[0].length) : source).replace(/\r\n/g, '\n');
  const separator = declared?.[1] ?? detectSeparator(text.slice(0, SAMPLE_CHARS));
  const rows: CsvCell[][] = [];
  let row: CsvCell[] = [];
  let column = 0;
  let start = 0;
  let quoted = false;

  const closeCell = (end: number) => {
    const raw = text.slice(start, end);
    if (raw) {
      const value = unquote(raw);
      if (value) row[column] = toCell(value);
    }
    start = end + 1;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (text[start] === '"') quoted = !quoted;
    } else if (!quoted && (char === separator || char === '\n' || char === '\r')) {
      closeCell(i);
      if (char === separator) column++;
      else {
        rows.push(row);
        row = [];
        column = 0;
      }
    }
  }
  if (start < text.length) closeCell(text.length);
  if (row.length) rows.push(row);
  return rows;
}

function detectSeparator(sample: string): string {
  const counts = new Map<string, number>();
  let quoted = false;
  for (const char of sample) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char in SEPARATOR_WEIGHT) counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  const [best] = [...counts].sort(([a, x], [b, y]) => y - x || SEPARATOR_WEIGHT[b] - SEPARATOR_WEIGHT[a]);
  return best?.[0] ?? ',';
}

function unquote(raw: string): string {
  return raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw;
}

function toCell(value: string): CsvCell {
  if (!value.trim()) return value;
  // ="00123" es la forma de Excel de escribir un texto; otra fórmula se conserva como texto.
  if (value.startsWith('=')) return /^="[\s\S]*"$/.test(value) ? value.slice(2, -1).replace(/""/g, '"') : value;
  if (value === 'TRUE' || value === 'FALSE') return value === 'TRUE';
  return toNumber(value) ?? toDate(value) ?? value;
}

/** Acepta separador de miles, "$", "%" y negativos entre paréntesis. */
function toNumber(value: string): number | undefined {
  const plain = Number(value);
  if (!Number.isNaN(plain)) return Number.isFinite(plain) ? plain : undefined;
  if (!/\d/.test(value)) return undefined;
  let divisor = 1;
  const clean = value
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/\$/g, '')
    .replace(/%/g, () => {
      divisor *= 100;
      return '';
    });
  const positive = Number(clean);
  if (!Number.isNaN(positive)) return positive / divisor;
  const negative = Number(clean.replace(/\((.*)\)/, '$1'));
  return Number.isNaN(negative) ? undefined : -negative / divisor;
}

/** Fecha en un formato que entiende el navegador; un texto con otras palabras no es una fecha. */
function toDate(value: string): Date | undefined {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const lower = value.toLowerCase();
  if (/jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/.test(lower)) {
    const letters = lower.replace(/[^a-z]/g, '');
    if (letters.length > 3 && !MONTHS.includes(letters)) return undefined;
  } else if (/[a-z]/.test(lower)) return undefined;
  const year = date.getFullYear();
  if (year < 1900 || year > 9999) return undefined;
  // Un texto suelto con un número ("Fila 1") el navegador lo lee como 1 de enero (de 2001).
  const isYearStart = date.getMonth() === 0 && date.getDate() === 1;
  if ((isYearStart || year === 2001) && /[^-0-9:,/\\]/.test(value)) return undefined;
  return date;
}

function formatCell(cell: CsvCell, header: string): string {
  if (typeof cell === 'number') {
    if (cell > EXCEL_SERIAL_MIN && (header.includes('date') || header.includes('_at'))) {
      return formatDate(new Date(Math.round((cell - EXCEL_EPOCH_DAYS) * MS_PER_DAY)));
    }
    const isCode = header === 'nit' || CODE_HEADERS.some((name) => header.includes(name));
    return isCode ? String(cell) : cell.toLocaleString('en-US', { maximumFractionDigits: 3 });
  }
  return cell instanceof Date ? formatDate(cell) : String(cell);
}

/** Con la hora local, sin pasar por UTC, para que no cambie el día. */
function formatDate(date: Date): string {
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${day} ${time}.${pad(date.getMilliseconds(), 3)}`;
}
