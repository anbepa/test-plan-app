/**
 * Endpoints para gestión de evidencias en Azure DevOps
 * Consulta de planes, carga de archivos, vinculación
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import {
  getAuthenticatedUser,
  toErrorResponse,
  getAzureConnectionWithSecret,
  respondAzureAuthFailure,
} from './_shared';
import { handleRiskMatrix } from './_risk-matrix';
import {
  handleGetUploadConfig,
  handleLinkAttachment,
  handleUploadAttachment,
  handleUploadEvidence,
} from './_work-item-attachments';
import { handleUpdateFields } from './_work-item-fields';

export { convertHuMarkersToMentions, applyHuMentions, sanitizeExtraFields } from './_work-item-fields';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    const { workItemId, action } = extractRouteParams(req);

    if (req.method === 'GET' && action === 'get-upload-config') {
      await handleGetUploadConfig(req, res, workItemId);
      return;
    }

    if (req.method === 'GET' && !['attachments', 'link-attachment'].includes(action || '')) {
      await handleGetWorkItem(req, res, workItemId);
      return;
    }

    if (req.method === 'POST' && action === 'attachments') {
      await handleUploadAttachment(req, res, workItemId);
      return;
    }

    if (req.method === 'POST' && action === 'risk-matrix') {
      await handleRiskMatrix(req, res, workItemId);
      return;
    }

    if (req.method === 'POST' && action === 'upload-evidence') {
      await handleUploadEvidence(req, res, workItemId);
      return;
    }

    if (req.method === 'PATCH') {
      if (action === 'update-fields') {
        await handleUpdateFields(req, res, workItemId);
        return;
      }
      if (action === 'link-attachment' || !action) {
        await handleLinkAttachment(req, res, workItemId);
        return;
      }
    }

    res.status(405).json({ message: 'Método no permitido.' });
  } catch (error: unknown) {
    const normalized = toErrorResponse(error);
    res.status(normalized.status).json(normalized.body);
  }
}

function extractRouteParams(req: VercelRequest): { workItemId: string; action?: string } {
  const queryWorkItemId = typeof req.query['workItemId'] === 'string' ? req.query['workItemId'].trim() : '';
  const queryAction = typeof req.query['action'] === 'string' ? req.query['action'].trim() : undefined;

  if (queryWorkItemId) {
    return {
      workItemId: queryWorkItemId,
      action: queryAction,
    };
  }

  const catchAllPath = req.query['path'];
  if (Array.isArray(catchAllPath) && catchAllPath.length > 0) {
    return {
      workItemId: String(catchAllPath[0] || ''),
      action: catchAllPath[1] ? String(catchAllPath[1]) : undefined,
    };
  }

  if (typeof catchAllPath === 'string' && catchAllPath.trim()) {
    const segments = catchAllPath.split('/').filter(Boolean);
    return {
      workItemId: segments[0] || '',
      action: segments[1],
    };
  }

  // Soporta ambientes donde req.query['0'] no existe y la ruta llega completa en req.url
  const rawQueryCatchAll = req.query['0'];
  if (typeof rawQueryCatchAll === 'string' && rawQueryCatchAll.trim()) {
    const segments = rawQueryCatchAll.split('/').filter(Boolean);
    return {
      workItemId: segments[0] || '',
      action: segments[1],
    };
  }

  const pathname = (req.url || '').split('?')[0];
  const marker = '/api/integrations/azure-devops/work-items/';
  const markerIndex = pathname.indexOf(marker);

  if (markerIndex >= 0) {
    const trailing = pathname.slice(markerIndex + marker.length);
    const segments = trailing.split('/').filter(Boolean);
    return {
      workItemId: segments[0] || '',
      action: segments[1],
    };
  }

  return { workItemId: '' };
}

/**
 * GET /api/integrations/azure-devops/work-items/:workItemId
 * Consulta un Work Item (plan) en Azure DevOps
 */
async function handleGetWorkItem(req: VercelRequest, res: VercelResponse, workItemId: string): Promise<void> {
  const user = await getAuthenticatedUser(req.headers);

  if (!workItemId) {
    res.status(400).json({ error: 'workItemId requerido' });
    return;
  }

  // Obtener configuración de Azure DevOps del usuario (conexión guardada)
  // Por defecto, usar la organización por defecto
  const connection = await getAzureConnectionWithSecret(user.id);

  if (!connection) {
    res.status(401).json({
      error: 'No hay conexión configurada con Azure DevOps',
      code: 'NO_CONNECTION',
    });
    return;
  }

  try {
    const apiVersion = '7.1';
    const url = `https://dev.azure.com/${connection.organization}/_apis/wit/workitems/${workItemId}?$expand=all&api-version=${apiVersion}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${Buffer.from(`:${connection.personal_access_token}`).toString('base64')}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      if (response.status === 404) {
        res.status(404).json({ error: 'Work Item no encontrado' });
        return;
      }
      if (response.status === 401 || response.status === 403) {
        await respondAzureAuthFailure(res, response.status, user.id, connection.organization);
        return;
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    const workItem = await response.json();
    res.status(200).json(workItem);
  } catch (error: any) {
    console.error('Error fetching work item:', error);
    res.status(500).json({ error: 'Error consultando plan en Azure DevOps' });
  }
}
