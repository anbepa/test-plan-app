/** Contenido de un archivo como `data:` URL. */
export function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer el archivo'));
    reader.readAsDataURL(blob);
  });
}

/** Contenido de un archivo en base64, sin el prefijo `data:`. */
export async function readBase64(blob: Blob): Promise<string> {
  const url = await readDataUrl(blob);
  return url.slice(url.indexOf(',') + 1);
}

/** Texto de un archivo: UTF-8 o, si no lo es, Windows-1252 (común en los CSV de Excel). */
export async function readText(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/** Tamaño real de una imagen; falla si el archivo no es una imagen válida. */
export function imageSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error('No se pudo procesar la imagen'));
    image.src = url;
  });
}
