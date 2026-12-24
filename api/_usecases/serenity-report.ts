/** Reporte Serenity generado por un release de Azure DevOps: iniciarlo, consultar su estado y firmar su enlace. */
import { ApiError, legacyError } from '../_core/errors';
import type { AzureConnectionGateway, FileStorageGateway, HttpFetch, SerenityReportGateway } from '../_core/ports';
import { markConnectionExpired } from './azure-connection';
import type { SerenityRuntimeConfig } from './serenity-config';

export interface SerenityReportDeps {
  reports: SerenityReportGateway;
  storage: FileStorageGateway;
  connections: AzureConnectionGateway;
  fetch: HttpFetch;
}

const BUCKET = 'execution-evidence';

const bundlePathOf = (userId: string, jobId: string) => `${userId}/serenity-bundles/${jobId}.json`;

/** El bundle que sube el navegador debe ser un `.json` en la carpeta del propio usuario (sin `..` ni `%`). */
const ownsBundle = (userId: string, path: string) => {
  const prefix = `${userId}/serenity-bundles/`;
  return (
    path.startsWith(prefix) &&
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.json$/.test(path.slice(prefix.length)) &&
    !path.includes('..')
  );
};

/** Ubica bucket y ruta de un objeto de Supabase Storage a partir de su URL (firmada, pública o autenticada). */
export function parseStorageObjectUrl(url: string): { bucket: string; path: string } | null {
  const match = String(url || '').match(/\/storage\/v1\/object\/(?:sign|public|authenticated)\/([^/?#]+)\/([^?#]+)/);
  if (!match) return null;
  return { bucket: decodeURIComponent(match[1]), path: decodeURIComponent(match[2]) };
}

function azureRequest(deps: SerenityReportDeps, url: string, personalAccessToken: string, body?: unknown) {
  const headers: Record<string, string> = {
    Authorization: `Basic ${Buffer.from(`:${personalAccessToken}`).toString('base64')}`,
    Accept: 'application/json',
    'User-Agent': 'test-plan-app',
  };
  if (body === undefined) return deps.fetch(url, { method: 'GET', headers });
  return deps.fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function resolveArtifactDownloadUrlFromRelease(data: any): string | null {
  const candidates = [
    data?.artifactDownloadUrl,
    data?.reportZipUrl,
    data?.variables?.SERENITY_REPORT_ZIP_URL?.value,
    data?.variables?.REPORT_ZIP_URL?.value,
    data?.variables?.ARTIFACT_DOWNLOAD_URL?.value,
    data?.environments?.[0]?.variables?.SERENITY_REPORT_ZIP_URL?.value,
    data?.environments?.[0]?.variables?.REPORT_ZIP_URL?.value,
    data?.environments?.[0]?.variables?.ARTIFACT_DOWNLOAD_URL?.value,
  ];

  for (const v of candidates) {
    const s = String(v || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
  }
  return null;
}

async function removeBundle(deps: SerenityReportDeps, userId: string, jobId: string): Promise<void> {
  try {
    await deps.storage.remove(BUCKET, [bundlePathOf(userId, jobId)]);
  } catch {
    /* no-op */
  }
}

/**
 * Elimina los reportes previos del mismo usuario y ejecución antes de guardar uno nuevo: solo se
 * conserva el último (sin histórico), con su bundle y su .zip.
 */
async function replacePreviousReports(deps: SerenityReportDeps, userId: string, executionId: string | null) {
  try {
    const oldRows = await deps.reports.listPrevious(userId, executionId);
    if (!oldRows.length) return;

    await Promise.all(oldRows.map((row) => removeBundle(deps, userId, row.id)));

    // También el .zip del reporte: si solo se borra la fila, el zip queda huérfano en Storage.
    const zipsByBucket = new Map<string, string[]>();
    for (const row of oldRows) {
      const location = parseStorageObjectUrl(row.artifact_download_url || '');
      if (!location) continue;
      zipsByBucket.set(location.bucket, [...(zipsByBucket.get(location.bucket) || []), location.path]);
    }
    await Promise.all([...zipsByBucket].map(([bucket, paths]) => deps.storage.remove(bucket, paths).catch(() => {})));

    await deps.reports.removePrevious(userId, executionId);
  } catch {
    /* no-op */
  }
}

async function triggerAzureRelease(
  deps: SerenityReportDeps,
  config: SerenityRuntimeConfig,
  bundleUrl: string,
  jobId: string,
): Promise<number> {
  const url = `https://vsrm.dev.azure.com/${encodeURIComponent(config.azureOrganization)}/${encodeURIComponent(config.azureProject)}/_apis/release/releases?api-version=7.1`;

  const body = {
    definitionId: config.releaseDefinitionId,
    description: `Serenity report — ${jobId}`,
    variables: {
      BUNDLE_URL: { value: bundleUrl },
      RUN_ID: { value: jobId },
      RUN_NAME: { value: jobId },
    },
  };

  const response = await azureRequest(deps, url, config.personalAccessToken, body);

  if (!response.ok) {
    const errText = await response.text();
    console.error('[serenity-report-azure] Error al crear release:', response.status, errText);
    if (response.status === 401) {
      // Azure rechaza el token: vencido, revocado o mal copiado.
      throw new ApiError(
        401,
        'El PAT de Azure DevOps está vencido o fue revocado. Genera uno nuevo con permiso Release (Read, write & execute) y actualízalo en Configuración > Azure DevOps.',
        { code: 'AZURE_PAT_INVALID' },
      );
    }
    if (response.status === 403) {
      throw new ApiError(
        403,
        'El PAT de Azure DevOps no tiene permiso para crear releases. Genera uno con permiso Release (Read, write & execute) y actualízalo en Configuración > Azure DevOps.',
        { code: 'AZURE_PAT_FORBIDDEN' },
      );
    }
    // Azure explica el rechazo en "message" (variable no editable, definición deshabilitada o
    // artefacto requerido): se muestra para que se pueda corregir.
    let azureMessage = '';
    try {
      azureMessage = String(JSON.parse(errText)?.message || '').trim();
    } catch {
      azureMessage = errText.trim().slice(0, 300);
    }
    throw new ApiError(
      502,
      `Azure DevOps no pudo crear el release (HTTP ${response.status})${azureMessage ? `: ${azureMessage}` : '.'}`,
    );
  }

  const data = (await response.json()) as any;
  const releaseId = data?.id;
  if (!releaseId) {
    throw new ApiError(502, 'No se pudo obtener el ID del release de Azure DevOps.');
  }

  console.log(`[serenity-report-azure] Release creado: ${releaseId}`);
  return releaseId;
}

/**
 * Enlace vigente al reporte. El que guarda el pipeline vence a las 24 h: aquí se vuelve a firmar con la
 * llave de servicio (la carpeta no es visible por RLS).
 */
export async function signReportLink(deps: SerenityReportDeps, userId: string, reportId: string) {
  if (!reportId) throw legacyError(400, 'Falta reportId.');

  const row = await deps.reports.findForUser(reportId, userId);
  if (!row?.artifact_download_url) {
    throw legacyError(404, 'No se encontró el reporte Serenity.', { code: 'REPORT_NOT_FOUND' });
  }

  const location = parseStorageObjectUrl(row.artifact_download_url);
  // No es un objeto de Supabase Storage: se devuelve tal cual.
  if (!location) return { url: row.artifact_download_url };

  const signedUrl = await deps.storage.sign(location.bucket, location.path, 3600);
  if (!signedUrl) {
    console.warn('[serenity-report-azure] No se pudo volver a firmar el reporte.');
    throw legacyError(410, 'El reporte Serenity ya no está disponible en el almacenamiento. Vuelve a generarlo.', {
      code: 'REPORT_GONE',
    });
  }
  return { url: signedUrl };
}

/**
 * Inicia el release que genera el reporte. El navegador sube el bundle a Storage (evita el límite de
 * 4,5 MB de Vercel) y manda su ruta; si no, el bundle llega en la petición y se sube aquí.
 */
export async function startReport(
  deps: SerenityReportDeps,
  userId: string,
  config: SerenityRuntimeConfig | null,
  body: any,
) {
  if (!config) throw legacyError(400, 'No hay configuración de Serenity Azure para este usuario.');

  if (!config.personalAccessToken) {
    throw legacyError(
      400,
      'No se encontró un Personal Access Token (PAT) de Azure DevOps para este usuario. Conecta primero la integración de Azure DevOps con un PAT válido con permisos Release (Read, Write & Execute).',
    );
  }

  const { bundle, bundlePath, executionId } = body || {};
  if (!bundle && !bundlePath) throw legacyError(400, 'Se requiere un bundle');
  if (bundlePath && !ownsBundle(userId, String(bundlePath)))
    throw legacyError(400, 'El bundle no pertenece a tu usuario.');

  const jobId = `serenity-azure-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;

  let bundleUrl: string;
  let bundleUploadedHere = false;
  let providedBundlePath: string | null = null;
  if (bundlePath) {
    // Lo firma la llave de servicio: el enlace es válido sin depender de RLS del navegador.
    const signedUrl = await deps.storage.sign(BUCKET, String(bundlePath), 21600); // 6 h: margen para colas de release
    if (!signedUrl) {
      console.error('[serenity-report-azure] Error firmando bundle provisto.');
      throw legacyError(502, 'Error al firmar el bundle en Storage.');
    }
    bundleUrl = signedUrl;
    providedBundlePath = String(bundlePath);
    console.log(`[serenity-report-azure] Bundle firmado desde path provisto: ${providedBundlePath}`);
  } else {
    try {
      const path = bundlePathOf(userId, jobId);
      await deps.storage.upload(BUCKET, path, JSON.stringify(bundle), 'application/json');
      const signedUrl = await deps.storage.sign(BUCKET, path, 3600);
      if (!signedUrl) throw new Error('Error al generar URL firmada para el bundle.');
      bundleUrl = signedUrl;
      bundleUploadedHere = true;
      console.log(`[serenity-report-azure] Bundle subido: ${bundleUrl}`);
    } catch (e) {
      console.error('[serenity-report-azure] Error subiendo bundle:', e);
      throw legacyError(502, 'Error al almacenar el bundle.');
    }
  }

  let releaseId: number;
  try {
    releaseId = await triggerAzureRelease(deps, config, bundleUrl, jobId);
  } catch (e: any) {
    if (bundleUploadedHere) await removeBundle(deps, userId, jobId);
    if (providedBundlePath) await deps.storage.remove(BUCKET, [providedBundlePath]).catch(() => {});
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      // Se marca la conexión para que Configuración muestre que hay que actualizar el PAT.
      if (e.status === 401) await markConnectionExpired(deps.connections, userId);
      // 424: falla una dependencia (el PAT), no la sesión de la app.
      throw legacyError(424, e.message, { code: e.debug?.['code'] });
    }
    const message =
      e instanceof ApiError
        ? e.message
        : e?.message
          ? `Error al crear release: ${e.message}`
          : 'Error al crear release.';
    throw legacyError(502, message);
  }

  // Fila pendiente para que el pipeline la actualice al terminar. Solo se conserva el último reporte.
  try {
    await replacePreviousReports(deps, userId, executionId || null);
    await deps.reports.savePending({ id: jobId, userId, executionId: executionId || null });
  } catch {
    /* no-op */
  }

  return {
    success: true,
    phase: 'running',
    jobId,
    releaseId,
    message: 'Release de Azure DevOps creado.',
  };
}

/** Estado del release; al terminar borra el bundle temporal. */
export async function pollReport(
  deps: SerenityReportDeps,
  userId: string,
  config: SerenityRuntimeConfig | null,
  query: { releaseId?: string; jobId?: string },
) {
  if (!config) throw legacyError(400, 'No hay configuración de Serenity Azure para este usuario.');

  const { releaseId, jobId } = query;
  if (!releaseId) throw legacyError(400, 'Falta releaseId.');

  const url = `https://vsrm.dev.azure.com/${encodeURIComponent(config.azureOrganization)}/${encodeURIComponent(config.azureProject)}/_apis/release/releases/${releaseId}?api-version=7.1`;
  const response = await azureRequest(deps, url, config.personalAccessToken);

  if (!response.ok) {
    const message = `Error consultando release: ${response.status}`;
    throw new ApiError(502, message, null, { status: 'error', message });
  }

  const data = (await response.json()) as any;
  const environments: any[] = data?.environments || [];
  const status: string = environments[0]?.status || 'unknown';

  if (status === 'succeeded' || status === 'rejected') {
    if (jobId) await removeBundle(deps, userId, jobId);

    if (status === 'succeeded') {
      const releaseUrl = `https://dev.azure.com/${encodeURIComponent(config.azureOrganization)}/${encodeURIComponent(config.azureProject)}/_releaseProgress?_a=release-pipeline-progress&releaseId=${releaseId}`;
      return {
        status: 'done',
        phase: 'completed',
        result: status,
        artifactDownloadUrl: resolveArtifactDownloadUrlFromRelease(data),
        releaseUrl,
        message: 'Release completado exitosamente.',
      };
    }

    return { status: 'done', phase: 'failed', result: status };
  }

  if (status === 'inProgress') {
    return { status: 'running', phase: 'inProgress', result: null };
  }

  return { status: 'running', phase: status, result: null };
}
