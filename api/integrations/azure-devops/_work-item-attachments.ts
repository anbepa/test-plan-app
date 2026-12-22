/** Adjuntos y evidencias de un work item: configuración de subida, carga y enlace. */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { getAuthenticatedUser, getAzureConnectionWithSecret, respondAzureAuthFailure } from './_shared';

/**
 * GET /api/integrations/azure-devops/work-items?workItemId=:id&action=get-upload-config
 * Devuelve la configuración necesaria para que el cliente suba archivos
 * DIRECTAMENTE a Azure DevOps, sin pasar el archivo por Vercel (evita límite 4.5MB).
 */
export async function handleGetUploadConfig(
  req: VercelRequest,
  res: VercelResponse,
  workItemId: string,
): Promise<void> {
  const user = await getAuthenticatedUser(req.headers);
  const projectId = typeof req.query['projectId'] === 'string' ? req.query['projectId'].trim() : '';
  const areaPath = typeof req.query['areaPath'] === 'string' ? req.query['areaPath'].trim() : '';
  const fileName = typeof req.query['fileName'] === 'string' ? req.query['fileName'].trim() : 'Evidencia.zip';

  const connection = await getAzureConnectionWithSecret(user.id);
  if (!connection) {
    res.status(401).json({ error: 'No hay conexión configurada con Azure DevOps', code: 'NO_CONNECTION' });
    return;
  }

  // Devuelve la URL de upload directa a Azure DevOps y el token Basic codificado
  // El cliente puede usar esto para subir el archivo directamente sin pasar por Vercel
  const apiVersion = '7.1';

  if (!projectId) {
    res.status(400).json({ error: 'projectId requerido para construir la URL de carga', code: 'MISSING_PROJECT_ID' });
    return;
  }

  const uploadUrl = `https://dev.azure.com/${connection.organization}/${encodeURIComponent(projectId)}/_apis/wit/attachments?fileName=${encodeURIComponent(fileName)}&uploadType=Simple&areaPath=${encodeURIComponent(areaPath)}&api-version=${apiVersion}`;
  const basicToken = Buffer.from(`:${connection.personal_access_token}`).toString('base64');

  res.status(200).json({
    uploadUrl,
    authHeader: `Basic ${basicToken}`,
    organization: connection.organization,
    workItemId,
  });
}

/**
 * POST /api/integrations/azure-devops/work-items/:workItemId/attachments
 * Carga un archivo como adjunto en Azure DevOps
 */
export async function handleUploadAttachment(
  req: VercelRequest,
  res: VercelResponse,
  workItemId: string,
): Promise<void> {
  const user = await getAuthenticatedUser(req.headers);
  const { fileName, areaPath, fileBlob } = req.body;

  if (!workItemId) {
    res.status(400).json({ error: 'workItemId requerido' });
    return;
  }

  if (!fileName || !fileBlob) {
    res.status(400).json({ error: 'fileName y fileBlob requeridos' });
    return;
  }

  const connection = await getAzureConnectionWithSecret(user.id);
  if (!connection) {
    res.status(401).json({ error: 'No hay conexión configurada' });
    return;
  }

  try {
    // Convertir fileBlob (base64) a Buffer
    const fileBuffer = Buffer.from(fileBlob, 'base64');

    const apiVersion = '7.1';
    const attachmentUrl = `https://dev.azure.com/${connection.organization}/_apis/wit/attachments?fileName=${encodeURIComponent(fileName)}&uploadType=Simple&areaPath=${encodeURIComponent(areaPath || '')}&api-version=${apiVersion}`;

    const response = await fetch(attachmentUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`:${connection.personal_access_token}`).toString('base64')}`,
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
      },
      body: fileBuffer,
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        await respondAzureAuthFailure(res, response.status, user.id, connection.organization);
        return;
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    const attachment = await response.json();
    res.status(201).json({
      id: attachment.id,
      url: attachment.url,
      size: attachment.size,
    });
  } catch (error: any) {
    console.error('Error uploading attachment:', error);
    res.status(500).json({ error: 'Error cargando archivo a Azure DevOps' });
  }
}

/**
 * POST /api/integrations/azure-devops/work-items?workItemId=:id&action=upload-evidence
 * Empaqueta Serenity + DOCX/PDF en un ZIP y lo carga a Azure DevOps para luego vincularlo.
 */
export async function handleUploadEvidence(req: VercelRequest, res: VercelResponse, workItemId: string): Promise<void> {
  const user = await getAuthenticatedUser(req.headers);
  const artifactDownloadUrl = String(req.body?.artifactDownloadUrl || '').trim();
  const extraFiles = Array.isArray(req.body?.extraFiles) ? req.body.extraFiles : [];
  const projectId = String(req.body?.projectId || '').trim();
  const areaPath = String(req.body?.areaPath || '').trim();
  const planTitle = String(req.body?.planTitle || '').trim();
  let fileName = String(req.body?.fileName || 'Evidencia.zip').trim();

  if (!workItemId) {
    res.status(400).json({ error: 'workItemId requerido' });
    return;
  }
  if (!projectId) {
    res.status(400).json({ error: 'projectId requerido' });
    return;
  }
  if (!artifactDownloadUrl && extraFiles.length === 0) {
    res.status(400).json({ error: 'No hay evidencias para cargar' });
    return;
  }

  const connection = await getAzureConnectionWithSecret(user.id);
  if (!connection) {
    res.status(401).json({ error: 'No hay conexión configurada' });
    return;
  }

  if (!/\.zip$/i.test(fileName)) {
    fileName += '.zip';
  }

  try {
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();

    // NOTA sobre límites:
    // El límite de 4.5MB de Vercel aplica SOLO al body de entrada de la request.
    // Aquí el artifact de Serenity NO viaja en el body: solo llega su URL y el
    // servidor lo descarga (fetch saliente) y lo sube a Azure (fetch saliente),
    // ninguno de los cuales está sujeto a ese límite. Por eso no validamos 4MB.
    // El único límite real es la memoria/tiempo de la función serverless.
    let totalInputSize = 0;

    // 1) Incluir artifact Serenity original como target.zip
    if (artifactDownloadUrl) {
      const artifactRes = await fetch(artifactDownloadUrl);
      if (!artifactRes.ok) {
        throw new Error(`No fue posible descargar el reporte de Serenity (${artifactRes.status}).`);
      }
      const artifactBuffer = Buffer.from(await artifactRes.arrayBuffer());
      totalInputSize += artifactBuffer.length;
      zip.file('target.zip', artifactBuffer);
    }

    // 2) Incluir extras generados en cliente (DOCX/PDF)
    for (const f of extraFiles) {
      const name = String(f?.name || '').trim();
      const base64 = String(f?.base64 || '').trim();
      if (!name || !base64) continue;

      const fileBuffer = Buffer.from(base64, 'base64');
      totalInputSize += fileBuffer.length;
      zip.file(name, fileBuffer);
    }

    // Generar ZIP con máxima compresión
    const zipBuffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 }, // Máxima compresión (0-9)
    });

    const basicToken = Buffer.from(`:${connection.personal_access_token}`).toString('base64');
    const apiVersion = '7.1';

    // 3) Cargar ZIP a Azure DevOps
    const attachmentUrl = `https://dev.azure.com/${connection.organization}/${encodeURIComponent(projectId)}/_apis/wit/attachments?fileName=${encodeURIComponent(fileName)}&uploadType=Simple&areaPath=${encodeURIComponent(areaPath || '')}&api-version=${apiVersion}`;
    const uploadRes = await fetch(attachmentUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicToken}`,
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
      },
      body: zipBuffer as any,
    });

    const uploadData = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok) {
      if (uploadRes.status === 401 || uploadRes.status === 403) {
        await respondAzureAuthFailure(res, uploadRes.status, user.id, connection.organization);
        return;
      }
      throw new Error(`Azure DevOps upload error: ${uploadRes.status}`);
    }

    // 4) Vincular adjunto al plan
    const patchUrl = `https://dev.azure.com/${connection.organization}/_apis/wit/workitems/${workItemId}?api-version=${apiVersion}`;
    const patchBody = [
      {
        op: 'add',
        path: '/relations/-',
        value: {
          rel: 'AttachedFile',
          url: uploadData.url,
          attributes: {
            comment: `Evidencia adjunta al plan: ${planTitle || workItemId}`,
          },
        },
      },
    ];

    const linkRes = await fetch(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Basic ${basicToken}`,
        'Content-Type': 'application/json-patch+json',
        Accept: 'application/json',
      },
      body: JSON.stringify(patchBody),
    });

    const linkData = await linkRes.json().catch(() => ({}));
    if (!linkRes.ok) {
      if (linkRes.status === 401 || linkRes.status === 403) {
        await respondAzureAuthFailure(res, linkRes.status, user.id, connection.organization);
        return;
      }
      throw new Error(`Azure DevOps link error: ${linkRes.status}`);
    }

    res.status(200).json({
      success: true,
      attachmentId: uploadData.id,
      attachmentUrl: uploadData.url,
      fileName,
      workItemId: linkData.id,
      message: `Evidencia "${fileName}" cargada y vinculada al plan ${workItemId}`,
    });
  } catch (error: any) {
    console.error('Error uploading evidence ZIP:', error);
    res.status(500).json({ error: error?.message || 'Error cargando evidencias a Azure DevOps' });
  }
}

/**
 * PATCH /api/integrations/azure-devops/work-items/:workItemId/link-attachment
 * Vincula un adjunto a un Work Item
 */
export async function handleLinkAttachment(req: VercelRequest, res: VercelResponse, workItemId: string): Promise<void> {
  const user = await getAuthenticatedUser(req.headers);
  const { attachmentUrl, planTitle } = req.body;

  if (!workItemId) {
    res.status(400).json({ error: 'workItemId requerido' });
    return;
  }

  if (!attachmentUrl) {
    res.status(400).json({ error: 'attachmentUrl requerido' });
    return;
  }

  const connection = await getAzureConnectionWithSecret(user.id);
  if (!connection) {
    res.status(401).json({ error: 'No hay conexión configurada' });
    return;
  }

  try {
    const apiVersion = '7.1';
    const patchUrl = `https://dev.azure.com/${connection.organization}/_apis/wit/workitems/${workItemId}?api-version=${apiVersion}`;

    const patchBody = [
      {
        op: 'add',
        path: '/relations/-',
        value: {
          rel: 'AttachedFile',
          url: attachmentUrl,
          attributes: {
            comment: `Evidencia Serenity adjunta al plan de pruebas`,
          },
        },
      },
    ];

    const response = await fetch(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Basic ${Buffer.from(`:${connection.personal_access_token}`).toString('base64')}`,
        'Content-Type': 'application/json-patch+json',
        Accept: 'application/json',
      },
      body: JSON.stringify(patchBody),
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        await respondAzureAuthFailure(res, response.status, user.id, connection.organization);
        return;
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    const result = await response.json();
    res.status(200).json({
      success: true,
      workItemId: result.id,
      message: `Evidencia vinculada al plan ${workItemId}`,
    });
  } catch (error: any) {
    console.error('Error linking attachment:', error);
    res.status(500).json({ error: 'Error vinculando archivo a plan' });
  }
}
