/** Plan (work item) en Azure DevOps: consultarlo, subir y vincular evidencias, actualizar campos e importar HU. */
import { ApiError, legacyError } from '../_core/errors';
import type { AzureConnectionGateway, HttpFetch } from '../_core/ports';
import { allowedUrl } from '../_core/safe-url';
import { applyHuMentions, mentionedHuIds, sanitizeExtraFields } from '../integrations/azure-devops/_work-item-fields';
import { isAzurePatRejection, rejectAzurePat } from './azure-connection';

export interface AzureWorkItemDeps {
  connections: AzureConnectionGateway;
  fetch: HttpFetch;
  /** Dirección del Supabase de la app: el único lugar desde el que se descargan reportes. */
  storageUrl?: string;
}

const API_VERSION = '7.1';

const basic = (pat: string) => `Basic ${Buffer.from(`:${pat}`).toString('base64')}`;

/**
 * Lo que falle dentro responde 500 `{ error: fallback }`, salvo los errores con cuerpo propio
 * (404, 424…), que pasan tal cual.
 */
async function orFail<T>(
  log: string,
  fallback: string | ((error: unknown) => string),
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    if (error instanceof ApiError && error.body) throw error;
    console.error(log, error);
    throw legacyError(500, typeof fallback === 'string' ? fallback : fallback(error));
  }
}

/** Azure rechazó el PAT: 424 (y conexión vencida si fue 401). */
const isAuthFailure = (status: number) => status === 401 || status === 403;

export async function getWorkItem(deps: AzureWorkItemDeps, userId: string, workItemId: string) {
  if (!workItemId) throw legacyError(400, 'workItemId requerido');

  const connection = await deps.connections.findWithSecret(userId);
  if (!connection) throw legacyError(401, 'No hay conexión configurada con Azure DevOps', { code: 'NO_CONNECTION' });

  return orFail('Error fetching work item:', 'Error consultando plan en Azure DevOps', async () => {
    const url = `https://dev.azure.com/${connection.organization}/_apis/wit/workitems/${workItemId}?$expand=all&api-version=${API_VERSION}`;
    const response = await deps.fetch(url, {
      method: 'GET',
      headers: {
        Authorization: basic(connection.personal_access_token),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      if (response.status === 404) throw legacyError(404, 'Work Item no encontrado');
      if (isAuthFailure(response.status)) {
        return rejectAzurePat(deps.connections, response.status, userId, connection.organization);
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    return response.json();
  });
}

/**
 * Lo necesario para que el navegador suba archivos DIRECTAMENTE a Azure DevOps, sin pasar el archivo
 * por Vercel (límite de 4,5 MB). Incluye la credencial del propio usuario: ver docs/migracion/inventario.md.
 */
export async function getUploadConfig(
  deps: AzureWorkItemDeps,
  userId: string,
  workItemId: string,
  input: { projectId: string; areaPath: string; fileName: string },
) {
  const connection = await deps.connections.findWithSecret(userId);
  if (!connection) throw legacyError(401, 'No hay conexión configurada con Azure DevOps', { code: 'NO_CONNECTION' });

  if (!input.projectId) {
    throw legacyError(400, 'projectId requerido para construir la URL de carga', { code: 'MISSING_PROJECT_ID' });
  }

  const uploadUrl = `https://dev.azure.com/${connection.organization}/${encodeURIComponent(input.projectId)}/_apis/wit/attachments?fileName=${encodeURIComponent(input.fileName)}&uploadType=Simple&areaPath=${encodeURIComponent(input.areaPath)}&api-version=${API_VERSION}`;

  return {
    uploadUrl,
    authHeader: basic(connection.personal_access_token),
    organization: connection.organization,
    workItemId,
  };
}

/** Carga un archivo (base64) como adjunto en Azure DevOps. */
export async function uploadAttachment(deps: AzureWorkItemDeps, userId: string, workItemId: string, body: any) {
  const { fileName, areaPath, fileBlob } = body;

  if (!workItemId) throw legacyError(400, 'workItemId requerido');
  if (!fileName || !fileBlob) throw legacyError(400, 'fileName y fileBlob requeridos');

  const connection = await deps.connections.findWithSecret(userId);
  if (!connection) throw legacyError(401, 'No hay conexión configurada');

  return orFail('Error uploading attachment:', 'Error cargando archivo a Azure DevOps', async () => {
    const fileBuffer = Buffer.from(fileBlob, 'base64');
    const attachmentUrl = `https://dev.azure.com/${connection.organization}/_apis/wit/attachments?fileName=${encodeURIComponent(fileName)}&uploadType=Simple&areaPath=${encodeURIComponent(areaPath || '')}&api-version=${API_VERSION}`;

    const response = await deps.fetch(attachmentUrl, {
      method: 'POST',
      headers: {
        Authorization: basic(connection.personal_access_token),
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
      },
      body: fileBuffer as any,
    });

    if (!response.ok) {
      if (isAuthFailure(response.status)) {
        return rejectAzurePat(deps.connections, response.status, userId, connection.organization);
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    const attachment = (await response.json()) as any;
    return { id: attachment.id, url: attachment.url, size: attachment.size };
  });
}

/** Empaqueta el reporte Serenity y los DOCX/PDF en un ZIP, lo carga a Azure DevOps y lo vincula al plan. */
export async function uploadEvidence(deps: AzureWorkItemDeps, userId: string, workItemId: string, body: any) {
  const artifactDownloadUrl = String(body?.artifactDownloadUrl || '').trim();
  const extraFiles = Array.isArray(body?.extraFiles) ? body.extraFiles : [];
  const projectId = String(body?.projectId || '').trim();
  const areaPath = String(body?.areaPath || '').trim();
  const planTitle = String(body?.planTitle || '').trim();
  let fileName = String(body?.fileName || 'Evidencia.zip').trim();

  if (!workItemId) throw legacyError(400, 'workItemId requerido');
  if (!projectId) throw legacyError(400, 'projectId requerido');
  if (!artifactDownloadUrl && extraFiles.length === 0) throw legacyError(400, 'No hay evidencias para cargar');

  // El servidor solo descarga reportes guardados en el Supabase de la app.
  const artifactUrl = artifactDownloadUrl ? allowedUrl(artifactDownloadUrl, deps.storageUrl) : null;
  if (artifactDownloadUrl && !artifactUrl) throw legacyError(400, 'La dirección del reporte no es válida.');

  const connection = await deps.connections.findWithSecret(userId);
  if (!connection) throw legacyError(401, 'No hay conexión configurada');

  if (!/\.zip$/i.test(fileName)) {
    fileName += '.zip';
  }

  return orFail(
    'Error uploading evidence ZIP:',
    (error) => (error as Error)?.message || 'Error cargando evidencias a Azure DevOps',
    async () => {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();

      // El límite de 4,5 MB de Vercel aplica solo al cuerpo de la petición: el reporte no viaja en él,
      // el servidor lo descarga y lo sube. El único límite real es la memoria y el tiempo de la función.

      // 1) Reporte Serenity original como target.zip. Sin redirecciones: podrían llevar a otro servidor.
      if (artifactUrl) {
        const artifactRes = await deps.fetch(artifactUrl, { redirect: 'error' });
        if (!artifactRes.ok) {
          throw new Error(`No fue posible descargar el reporte de Serenity (${artifactRes.status}).`);
        }
        zip.file('target.zip', Buffer.from(await artifactRes.arrayBuffer()));
      }

      // 2) Extras generados en el navegador (DOCX/PDF)
      for (const f of extraFiles) {
        const name = String(f?.name || '').trim();
        const base64 = String(f?.base64 || '').trim();
        if (!name || !base64) continue;
        zip.file(name, Buffer.from(base64, 'base64'));
      }

      const zipBuffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 9 },
      });

      const authorization = basic(connection.personal_access_token);

      // 3) Cargar el ZIP a Azure DevOps
      const attachmentUrl = `https://dev.azure.com/${connection.organization}/${encodeURIComponent(projectId)}/_apis/wit/attachments?fileName=${encodeURIComponent(fileName)}&uploadType=Simple&areaPath=${encodeURIComponent(areaPath || '')}&api-version=${API_VERSION}`;
      const uploadRes = await deps.fetch(attachmentUrl, {
        method: 'POST',
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/octet-stream',
          Accept: 'application/json',
        },
        body: zipBuffer as any,
      });

      const uploadData = (await uploadRes.json().catch(() => ({}))) as any;
      if (!uploadRes.ok) {
        if (isAuthFailure(uploadRes.status)) {
          return rejectAzurePat(deps.connections, uploadRes.status, userId, connection.organization);
        }
        throw new Error(`Azure DevOps upload error: ${uploadRes.status}`);
      }

      // 4) Vincular el adjunto al plan
      const linkRes = await linkFile(
        deps,
        connection.organization,
        authorization,
        workItemId,
        uploadData.url,
        `Evidencia adjunta al plan: ${planTitle || workItemId}`,
      );

      const linkData = (await linkRes.json().catch(() => ({}))) as any;
      if (!linkRes.ok) {
        if (isAuthFailure(linkRes.status)) {
          return rejectAzurePat(deps.connections, linkRes.status, userId, connection.organization);
        }
        throw new Error(`Azure DevOps link error: ${linkRes.status}`);
      }

      return {
        success: true,
        attachmentId: uploadData.id,
        attachmentUrl: uploadData.url,
        fileName,
        workItemId: linkData.id,
        message: `Evidencia "${fileName}" cargada y vinculada al plan ${workItemId}`,
      };
    },
  );
}

/** Vincula un adjunto ya cargado a un work item. */
export async function linkAttachment(deps: AzureWorkItemDeps, userId: string, workItemId: string, body: any) {
  const { attachmentUrl } = body;

  if (!workItemId) throw legacyError(400, 'workItemId requerido');
  if (!attachmentUrl) throw legacyError(400, 'attachmentUrl requerido');

  const connection = await deps.connections.findWithSecret(userId);
  if (!connection) throw legacyError(401, 'No hay conexión configurada');

  return orFail('Error linking attachment:', 'Error vinculando archivo a plan', async () => {
    const response = await linkFile(
      deps,
      connection.organization,
      basic(connection.personal_access_token),
      workItemId,
      attachmentUrl,
      'Evidencia Serenity adjunta al plan de pruebas',
    );

    if (!response.ok) {
      if (isAuthFailure(response.status)) {
        return rejectAzurePat(deps.connections, response.status, userId, connection.organization);
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    const result = (await response.json()) as any;
    return { success: true, workItemId: result.id, message: `Evidencia vinculada al plan ${workItemId}` };
  });
}

function linkFile(
  deps: AzureWorkItemDeps,
  organization: string,
  authorization: string,
  workItemId: string,
  url: unknown,
  comment: string,
): Promise<Response> {
  const patchUrl = `https://dev.azure.com/${organization}/_apis/wit/workitems/${workItemId}?api-version=${API_VERSION}`;
  const patchBody = [{ op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url, attributes: { comment } } }];
  return deps.fetch(patchUrl, {
    method: 'PATCH',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json-patch+json',
      Accept: 'application/json',
    },
    body: JSON.stringify(patchBody),
  });
}

/** Actualiza título, descripción (con menciones a otras HU) y campos adicionales del plan. */
export async function updateFields(deps: AzureWorkItemDeps, userId: string, workItemId: string, body: any) {
  return orFail('Error updating work item fields:', 'Error actualizando campos en Azure DevOps', async () => {
    const connection = await deps.connections.findWithSecret(userId, null);
    if (!connection || connection.status === 'disconnected') throw legacyError(404, 'Azure DevOps no configurado');

    const { title, description } = body || {};
    const patchBody: { op: string; path: string; value: string }[] = [];

    if (typeof title === 'string' && title.trim()) {
      patchBody.push({ op: 'add', path: '/fields/System.Title', value: title.trim() });
    }

    if (typeof description === 'string' && description.trim()) {
      // Las HU marcadas en el HTML (data-azure-hu) pasan a menciones (#ID), que Azure muestra como ficha.
      const withMentions = await convertHuMentions(
        deps,
        description.trim(),
        connection.organization,
        connection.personal_access_token,
      );
      patchBody.push({ op: 'add', path: '/fields/System.Description', value: withMentions });
    }

    // Campos adicionales: solo personalizados o de proceso; los System.* no se tocan por esta vía.
    const extraFields = sanitizeExtraFields(body?.fields);
    if (extraFields === null) throw legacyError(400, 'Campos adicionales inválidos');
    Object.entries(extraFields).forEach(([ref, value]) => {
      patchBody.push({ op: 'add', path: `/fields/${ref}`, value });
    });

    if (patchBody.length === 0) throw legacyError(400, 'No se proporcionaron campos para actualizar');

    const patchUrl = `https://dev.azure.com/${encodeURIComponent(connection.organization)}/_apis/wit/workitems/${encodeURIComponent(workItemId)}?api-version=${API_VERSION}`;
    const response = await deps.fetch(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: basic(connection.personal_access_token),
        'Content-Type': 'application/json-patch+json',
        Accept: 'application/json',
      },
      body: JSON.stringify(patchBody),
    });

    if (!response.ok) {
      if (isAuthFailure(response.status)) {
        return rejectAzurePat(deps.connections, response.status, userId, connection.organization);
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    const result = (await response.json()) as any;
    return {
      success: true,
      id: result.id,
      rev: result.rev,
      message: `Plan ${workItemId} actualizado correctamente en Azure DevOps`,
    };
  });
}

/** Solo se enlazan los IDs que existen en Azure; si no se pueden validar, el plan va con texto plano. */
export async function convertHuMentions(
  deps: Pick<AzureWorkItemDeps, 'fetch'>,
  html: string,
  organization: string,
  personalAccessToken: string,
): Promise<string> {
  const ids = mentionedHuIds(html);
  let projects = new Map<string, string>();
  if (ids.length) {
    try {
      projects = await fetchWorkItemProjects(deps, organization, personalAccessToken, ids);
    } catch (error) {
      console.warn('[azure-devops] No se pudieron validar las HUs para las menciones:', error);
    }
  }
  return applyHuMentions(html, organization, projects);
}

/** Devuelve ID → proyecto de los work items que existen (los demás se omiten). */
async function fetchWorkItemProjects(
  deps: Pick<AzureWorkItemDeps, 'fetch'>,
  organization: string,
  personalAccessToken: string,
  ids: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const url = `https://dev.azure.com/${encodeURIComponent(organization)}/_apis/wit/workitems?ids=${chunk.join(',')}&fields=System.Id,System.TeamProject&errorPolicy=omit&api-version=${API_VERSION}`;
    const response = await deps.fetch(url, {
      headers: { Authorization: basic(personalAccessToken), Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} al validar work items`);
    const data = (await response.json()) as any;
    for (const item of data?.value || []) {
      const id = item?.id ?? item?.fields?.['System.Id'];
      const project = item?.fields?.['System.TeamProject'];
      if (id && project) result.set(String(id), String(project));
    }
  }
  return result;
}

export interface ImportUserStoryDeps {
  connections: AzureConnectionGateway;
  /** Lee la HU de Azure; falla con ApiError 401 si Azure rechaza el PAT. */
  importStory(organization: string, personalAccessToken: string, userStoryId: number): Promise<unknown>;
}

export async function importUserStory(deps: ImportUserStoryDeps, userId: string, rawUserStoryId: unknown) {
  const userStoryId = Number(rawUserStoryId);
  if (!Number.isInteger(userStoryId) || userStoryId <= 0) {
    throw new ApiError(400, 'ID de HU inválido. Debe ser un número entero positivo.');
  }

  const connection = await deps.connections.findWithSecret(userId, null);
  if (!connection || connection.status === 'disconnected') {
    throw new ApiError(404, 'Azure DevOps no está configurado para este usuario.');
  }

  try {
    return await deps.importStory(connection.organization, connection.personal_access_token, userStoryId);
  } catch (error) {
    if (isAzurePatRejection(error)) return rejectAzurePat(deps.connections, 401, userId, connection.organization);
    throw error;
  }
}
