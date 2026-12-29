import type { QaChatFile, QaToolContext } from './qa-agent.models';

/** Archivos que el usuario adjunta en el chat (📎): qué son y cómo leer su texto. */

export type ChatFileKind = 'image' | 'text' | 'table' | 'excel' | 'other';

const TABLE_EXTENSIONS = ['csv', 'tsv'];
const EXCEL_EXTENSIONS = ['xlsx', 'xlsm'];
const TEXT_EXTENSIONS = [
  'txt',
  'log',
  'out',
  'json',
  'xml',
  'yml',
  'yaml',
  'md',
  'sql',
  'html',
  'feature',
  'properties',
];
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];

export function chatFileKind({ name, type }: Pick<QaChatFile, 'name' | 'type'>): ChatFileKind {
  const extension = name.toLowerCase().split('.').pop() ?? '';
  if (IMAGE_EXTENSIONS.includes(extension)) return 'image';
  if (EXCEL_EXTENSIONS.includes(extension)) return 'excel';
  if (TABLE_EXTENSIONS.includes(extension)) return 'table';
  if (TEXT_EXTENSIONS.includes(extension) || type.startsWith('text/')) return 'text';
  // Un .svg o un formato raro no se puede dibujar como evidencia de forma segura.
  return 'other';
}

/** El archivo del chat por su nombre; si no está, el error dice cuáles hay. */
export function chatFile(ctx: Pick<QaToolContext, 'files'>, name: string): QaChatFile {
  const files = ctx.files();
  const file = files.find((f) => f.name === name) ?? files.find((f) => f.name.toLowerCase() === name.toLowerCase());
  if (file) return file;
  throw new Error(
    files.length
      ? `No hay un archivo «${name}» en el chat. Adjuntos: ${files.map((f) => f.name).join(', ')}.`
      : 'El usuario no ha adjuntado archivos en el chat (botón 📎).',
  );
}

export function fileSizeLabel(size: number): string {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

const KIND_NOTE: Record<ChatFileKind, string> = {
  image: 'imagen: no puedes ver su contenido',
  text: 'texto: léelo con read_attachment',
  table: 'tabla: léela con read_attachment',
  excel: 'Excel: léelo con read_attachment',
  other: 'formato que no puedes leer',
};

/** Lo que el modelo sabe de los adjuntos: nombre, tamaño y si puede leerlos. */
export function withFilesNote(question: string, files: readonly QaChatFile[]): string {
  if (!files.length) return question;
  const list = files.map((file) => `${file.name} (${KIND_NOTE[chatFileKind(file)]}, ${fileSizeLabel(file.size)})`);
  return `${question}\n\n[Archivos adjuntos en el chat con 📎: ${list.join('; ')}]`;
}

export function fileBytes({ base64 }: Pick<QaChatFile, 'base64'>): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}
