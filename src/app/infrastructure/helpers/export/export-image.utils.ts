import type { AssetEvidence } from '@domain/models/hu-data.model';
import { logWarning } from '@shared/utils/log-error';

/** Texto de la celda cuando el paso no tiene evidencias (el mismo en Word, PDF y Excel). */
export const EVIDENCE_PLACEHOLDER = 'Imagen de la evidencias';

const JPEG_QUALITY = 0.92;

/**
 * Escala dimensiones manteniendo proporción dentro del máximo indicado.
 */
export function scaleImageDimensions(
  w: number,
  h: number,
  maxW: number,
  maxH: number,
): { width: number; height: number } {
  if (w <= 0 || h <= 0) return { width: maxW, height: maxH };
  const ratio = Math.min(maxW / w, maxH / h, 1);
  return { width: Math.round(w * ratio), height: Math.round(h * ratio) };
}

/**
 * La evidencia con las medidas reales de su imagen (si no coinciden se vería estirada) y en un formato
 * que abren Word y Excel: las guardadas vienen en WebP, que muchas versiones no reconocen.
 */
export async function imageForDocument(evidence: AssetEvidence): Promise<AssetEvidence> {
  const source = evidence.base64Data;
  if (evidence.type === 'csv' || !source) return evidence;
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const { naturalWidth, naturalHeight } = image;
    const base64Data = /^data:image\/(png|jpe?g|gif);/.test(source) ? source : toJpeg(image);
    return { ...evidence, base64Data, naturalWidth, naturalHeight };
  } catch (error) {
    logWarning('No se pudo preparar una imagen para el documento', error);
    return evidence;
  }
}

function toJpeg(image: HTMLImageElement): string {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
}
