/**
 * Una sola función para las lecturas nuevas de Azure DevOps del Agente de QA
 * (`/api/integrations/azure-devops/devops/*`): work items (WIQL) y Test Plans.
 * La lógica está en `../_devops.ts` (pura, probada con `fetch` simulado).
 */
import { githubTokenFromEnv } from '../_automation-github';
import { VercelRequest, VercelResponse } from '@vercel/node';
import fetch from 'node-fetch';
import {
  getAuthenticatedUser,
  getAzureConnectionWithSecret,
  respondAzureAuthFailure,
  toErrorResponse,
} from '../_shared';
import { DevopsError, routeDevops, type Fetcher } from '../_devops';

const MARKER = '/api/integrations/azure-devops/devops/';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  let userId = '';
  let organization = '';
  try {
    const user = await getAuthenticatedUser(req.headers);
    userId = user.id;
    const connection = await getAzureConnectionWithSecret(user.id);
    if (!connection) {
      res.status(424).json({ message: 'No hay conexión configurada con Azure DevOps.', code: 'NO_CONNECTION' });
      return;
    }
    organization = connection.organization;
    const result = await routeDevops(
      { method: req.method || 'GET', segments: segmentsOf(req), query: queryOf(req), body: req.body },
      {
        organization,
        defaultProject: process.env['AZURE_DEVOPS_DEFAULT_PROJECT'] || undefined,
        authorization: `Basic ${Buffer.from(`:${connection.personal_access_token}`).toString('base64')}`,
        fetch: fetch as unknown as Fetcher,
        githubToken: githubTokenFromEnv(process.env).token,
        githubEnvNames: githubTokenFromEnv(process.env).names,
        runtimeEnv: process.env['VERCEL_ENV'] || undefined,
      },
    );
    res.status(200).json(result);
  } catch (error: unknown) {
    if (error instanceof DevopsError) {
      if (error.azureStatus) {
        await respondAzureAuthFailure(res, error.azureStatus, userId, organization);
        return;
      }
      res.status(error.status).json({ message: error.message });
      return;
    }
    const normalized = toErrorResponse(error);
    res.status(normalized.status).json(normalized.body);
  }
}

function segmentsOf(req: VercelRequest): string[] {
  const path = req.query['path'];
  if (Array.isArray(path) && path.length) return path.map(String);
  if (typeof path === 'string' && path.trim()) return path.split('/').filter(Boolean);
  const pathname = (req.url || '').split('?')[0];
  const index = pathname.indexOf(MARKER);
  return index >= 0
    ? pathname
        .slice(index + MARKER.length)
        .split('/')
        .filter(Boolean)
    : [];
}

function queryOf(req: VercelRequest): Record<string, string | undefined> {
  const query: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.query)) {
    if (key !== 'path') query[key] = Array.isArray(value) ? value[0] : value;
  }
  return query;
}
