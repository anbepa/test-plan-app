/**
 * Evidencias de un plan (work item) en Azure DevOps: consulta, carga de archivos, vínculo, campos y
 * Matriz de Riesgos. Las reglas están en `_usecases/azure-work-item.ts` y `_usecases/risk-matrix.ts`.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { azureConnections } from '../../_adapters/supabase/azure-connections';
import { ApiError } from '../../_core/errors';
import { endpoint, queryText, Reply } from '../../_endpoint';
import {
  type AzureWorkItemDeps,
  convertHuMentions,
  getUploadConfig,
  getWorkItem,
  linkAttachment,
  updateFields,
  uploadAttachment,
  uploadEvidence,
} from '../../_usecases/azure-work-item';
import { riskMatrixDeps, uploadRisks } from './_risk-matrix';
import { getAuthenticatedUser } from './_shared';

export { applyHuMentions, sanitizeExtraFields } from './_work-item-fields';

const deps = (): AzureWorkItemDeps => ({
  connections: azureConnections,
  fetch: (input, init) => fetch(input, init),
  storageUrl: process.env['SUPABASE_URL'],
});

/** Convierte las marcas de HU en menciones de Azure DevOps con la red del servidor. */
export function convertHuMarkersToMentions(html: string, organization: string, personalAccessToken: string) {
  return convertHuMentions(deps(), html, organization, personalAccessToken);
}

const notAllowed = () => new ApiError(405, 'Método no permitido.');
const userOf = (req: VercelRequest) => getAuthenticatedUser(req.headers);

const routes = endpoint({
  GET: async (req) => {
    const { workItemId, action } = extractRouteParams(req);
    if (action === 'get-upload-config') {
      const user = await userOf(req);
      const fileName = typeof req.query['fileName'] === 'string' ? req.query['fileName'].trim() : 'Evidencia.zip';
      return getUploadConfig(deps(), user.id, workItemId, {
        projectId: queryText(req, 'projectId'),
        areaPath: queryText(req, 'areaPath'),
        fileName,
      });
    }
    if (['attachments', 'link-attachment'].includes(action || '')) throw notAllowed();
    const user = await userOf(req);
    return getWorkItem(deps(), user.id, workItemId);
  },
  POST: async (req) => {
    const { workItemId, action } = extractRouteParams(req);
    if (action === 'attachments') {
      const user = await userOf(req);
      return new Reply(201, await uploadAttachment(deps(), user.id, workItemId, req.body));
    }
    if (action === 'risk-matrix') {
      await userOf(req);
      return uploadRisks(riskMatrixDeps(), workItemId, req.body);
    }
    if (action === 'upload-evidence') {
      const user = await userOf(req);
      return uploadEvidence(deps(), user.id, workItemId, req.body);
    }
    throw notAllowed();
  },
  PATCH: async (req) => {
    const { workItemId, action } = extractRouteParams(req);
    if (action === 'update-fields') {
      const user = await userOf(req);
      return updateFields(deps(), user.id, workItemId, req.body);
    }
    if (action === 'link-attachment' || !action) {
      const user = await userOf(req);
      return linkAttachment(deps(), user.id, workItemId, req.body);
    }
    throw notAllowed();
  },
});

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  await routes(req, res);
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
