/** Texto de la celda cuando el paso no tiene evidencias (el mismo en Word, PDF y Excel). */
export const EVIDENCE_PLACEHOLDER = 'Imagen de la evidencias';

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
