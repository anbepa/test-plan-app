import type { AiProxyDeps } from './_ai-retry';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 15000;

/** Dirección de una imagen guardada en el Supabase de la app, o `null` si es de otro lugar. */
function allowedUrl(value: unknown, supabaseUrl: string | undefined): string | null {
  if (typeof value !== 'string' || !supabaseUrl) return null;
  try {
    const url = new URL(value);
    const clean = !url.username && !url.password;
    return clean && url.protocol === 'https:' && url.origin === new URL(supabaseUrl).origin ? url.href : null;
  } catch {
    return null;
  }
}

async function download(deps: AiProxyDeps, url: string): Promise<{ mime_type: string; data: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    // Sin redirecciones: podrían llevar a otro servidor.
    const response = await deps.fetch(url, { redirect: 'error', size: MAX_IMAGE_BYTES, signal: controller.signal });
    if (!response.ok) {
      console.error(`[PROXY] Error al descargar la imagen (${response.status})`);
      return null;
    }
    const type = response.headers.get('content-type') || 'image/jpeg';
    if (!type.startsWith('image/')) return null;
    return { mime_type: type, data: (await response.buffer()).toString('base64') };
  } catch (error) {
    console.error('[PROXY] Error al procesar la imagen:', error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Cambia cada `image_url` por la imagen en base64; la que no se pueda usar se quita de la petición. */
export async function resolveImageUrls(deps: AiProxyDeps, apiBody: any): Promise<void> {
  const supabaseUrl = deps.env('SUPABASE_URL');
  for (const content of apiBody?.contents ?? []) {
    if (!content.parts) continue;
    const parts = [];
    for (const part of content.parts) {
      if (!part.image_url) {
        parts.push(part);
        continue;
      }
      const url = allowedUrl(part.image_url, supabaseUrl);
      const image = url && (await download(deps, url));
      if (image) parts.push({ inline_data: image });
    }
    content.parts = parts;
  }
}
