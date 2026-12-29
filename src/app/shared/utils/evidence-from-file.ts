import type { AssetEvidence } from '@domain/models/hu-data.model';
import { readCsvTable } from './csv-table';
import { imageSize, readText } from './files';

/** Archivo del equipo ya leído, con lo que se va a guardar de él. */
export interface EvidenceFile {
  name: string;
  kind: 'image' | 'text' | 'table' | 'excel';
  /** Tipo MIME (imágenes). */
  type: string;
  base64: string;
  bytes: Uint8Array<ArrayBuffer>;
  description?: string;
  /** Texto: líneas que se guardan (desde 1). Sin ellas, el archivo completo. */
  lines?: { from: number; to: number };
  /** Excel: hoja que se guarda; sin ella, la primera con datos. */
  sheet?: string;
}

/** Un texto más largo no se puede revisar en el reporte: se pide elegir las líneas. */
export const MAX_TEXT_EVIDENCE_LINES = 300;

/** Convierte un archivo en una evidencia como las que carga la pantalla de ejecución. */
export async function evidenceFromFile(file: EvidenceFile, stepId: string): Promise<AssetEvidence> {
  const base = {
    stepId,
    fileName: file.name,
    description: file.description?.trim() || undefined,
    timestamp: Date.now(),
  };
  if (file.kind === 'image') {
    const data = `data:${file.type || 'image/png'};base64,${file.base64}`;
    const size = await imageSize(data).catch(() => {
      throw new Error(`«${file.name}» no es una imagen válida`);
    });
    return {
      ...base,
      id: evidenceId('img'),
      type: 'image',
      base64Data: data,
      originalBase64: data,
      naturalWidth: size.width,
      naturalHeight: size.height,
    };
  }
  return { ...base, id: evidenceId('csv'), type: 'csv', ...(await tableOf(file)) };
}

async function tableOf(file: EvidenceFile): Promise<Partial<AssetEvidence>> {
  if (file.kind === 'excel') {
    const { openExcel } = await import('./excel-table');
    const excel = await openExcel(file.bytes.buffer);
    const sheet = file.sheet ?? excel.sheets[0];
    if (!sheet) throw new Error(`«${file.name}» no tiene datos`);
    if (!excel.sheets.includes(sheet)) {
      throw new Error(`«${file.name}» no tiene la hoja «${sheet}». Hojas: ${excel.sheets.join(', ')}`);
    }
    const { data, format } = excel.read(sheet);
    // Sin "Encabezado": taparía el formato que ya trae la primera fila.
    return { tabularData: data, tableFormat: format, csvConfig: { hasHeader: false, delimiter: ',' } };
  }
  const text = await readText(new Blob([file.bytes]));
  if (file.kind === 'table') return { tabularData: readCsvTable(text), csvConfig: { hasHeader: true, delimiter: ',' } };
  const all = splitLines(text);
  const { from, to } = file.lines ?? { from: 1, to: all.length };
  const lines = all.slice(from - 1, to);
  if (!lines.length)
    throw new Error(`«${file.name}» tiene ${all.length} líneas: no hay nada entre la ${from} y la ${to}`);
  if (lines.length > MAX_TEXT_EVIDENCE_LINES) {
    throw new Error(
      `«${file.name}» son ${lines.length} líneas y como evidencia caben ${MAX_TEXT_EVIDENCE_LINES}: indica las líneas que prueban el resultado`,
    );
  }
  return {
    tabularData: [['Línea', file.name], ...lines.map((line, index) => [String(from + index), line])],
    csvConfig: { hasHeader: true, delimiter: ',' },
  };
}

/** Líneas de un texto, sin la vacía del final. */
export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 1 && !lines[lines.length - 1]) lines.pop();
  return lines;
}

const evidenceId = (prefix: string): string => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
