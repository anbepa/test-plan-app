/** Direcciones de la API de Azure DevOps que el agente puede leer. */
import { DevopsError, orgUrl, type DevopsEnv } from './_devops';

const BLOCKED_API =
  /(^|\/)_apis\/(serviceendpoint|distributedtask\/securefiles|securefiles|tokens?|tokenadmin|tokenrevocations|security|accesscontrol|accesscontrollists|securitynamespaces|graph\/descriptors|sshkeys)/i;

// ─── API de lectura general ─────────────────────────────────────────────────

/**
 * Normaliza lo que manda el agente (ruta relativa o URL completa de la organización) a una URL
 * de la API de la organización. Lanza 400 si sale de la organización o no es una API.
 */
export function apiUrl(env: DevopsEnv, raw: string | undefined): string {
  let path = (raw || '').trim();
  if (!path) throw new DevopsError(400, 'Falta route (ruta de la API, p. ej. "Proyecto/_apis/build/builds/123").');
  if (path.length > 1_000 || /[\u0000-\u001f\\]/.test(path)) throw new DevopsError(400, 'Ruta no válida.');
  if (/^https?:\/\//i.test(path)) {
    const url = new URL(path);
    const org = env.organization.toLowerCase();
    const segments = url.pathname.split('/').filter(Boolean);
    const host = url.hostname.toLowerCase();
    if (
      (host === 'dev.azure.com' || host === 'vsrm.dev.azure.com') &&
      decodeURIComponent(segments[0] || '').toLowerCase() === org
    ) {
      segments.shift();
    } else if (host !== `${org}.visualstudio.com` && host !== `${org}.vsrm.visualstudio.com`) {
      throw new DevopsError(400, 'Solo se pueden leer URLs de la organización de Azure DevOps configurada.');
    }
    path = `${segments.join('/')}${url.search}`;
  }
  path = path.replace(/^\/+/, '');
  const [pathname] = path.split('?');
  if (pathname.split('/').some((s) => s === '..' || s === '.')) throw new DevopsError(400, 'Ruta no válida.');
  if (!/(^|\/)_apis\//i.test(pathname)) {
    throw new DevopsError(400, 'La ruta debe ser de la API (contener "_apis/"). Para pipelines usa inspect_pipeline.');
  }
  if (BLOCKED_API.test(pathname))
    throw new DevopsError(403, 'Esa API no está permitida para el agente (credenciales o permisos).');
  // Las APIs de Release (pipelines clásicos) viven en el host vsrm.
  return `${/(^|\/)_apis\/release\//i.test(pathname) ? vsrmUrl(env) : orgUrl(env)}/${path}`;
}

export function vsrmUrl(env: DevopsEnv): string {
  return `https://vsrm.dev.azure.com/${encodeURIComponent(env.organization)}`;
}
