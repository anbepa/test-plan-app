import { VercelRequest, VercelResponse } from '@vercel/node';
import {
  ApiError,
  getAuthenticatedUser,
  getAzureConnectionWithSecret,
  getSupabaseClients,
  markAzureConnectionExpired,
  toErrorResponse,
  AZURE_PAT_EXPIRED_MESSAGE,
} from '../azure-devops/_shared';

// Núcleo CommonJS compartido con local-api-server.js (ver _azure-repos-core.js).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const core = require('./_azure-repos-core.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const githubSource = require('./_github-connection.js');
import * as qaData from './_qa-data';

/**
 * Router catch-all del Agente de exploración de código (Azure Repos o GitHub).
 * Una sola Serverless Function para todas las rutas (límite Hobby: 12).
 *
 * El ciclo del agente (LLM + herramientas) se orquesta desde el frontend:
 * cada request aquí es corto (lectura de árbol/archivos/búsqueda), por lo que
 * nunca se acerca al maxDuration de Vercel.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  let userId: string | null = null;
  let organization: string | null = null;
  try {
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    const route = normalizePath(req.query['path']).join('/');
    const method = String(req.method || 'GET').toUpperCase();

    const isGithubConnection = route === 'github/connection';
    if (method !== 'GET' && method !== 'POST' && !(isGithubConnection && method === 'DELETE')) {
      res.status(405).json({ message: 'Método no permitido.' });
      return;
    }

    const user = await getAuthenticatedUser(req.headers);
    userId = user.id;

    // Datos reales de QA (stage BD_CONSULTA de Azure DevOps): no dependen del origen del código.
    if (route === 'qa-data/start' && method === 'POST') {
      res.status(200).json(await qaData.startQaData(user.id, req.headers, req.body));
      return;
    }
    if (route === 'qa-data/status' && method === 'GET') {
      res.status(200).json(await qaData.qaDataStatus(user.id, req.headers, req.query));
      return;
    }

    // Origen GitHub (cabecera X-Code-Provider: github) y su conexión.
    const githubResult = await githubSource.maybeHandleGithub({
      adminClient: getSupabaseClients().adminClient,
      userId: user.id,
      route,
      method,
      query: req.query,
      body: req.body,
      headers: req.headers,
      loadAzureLinks: async (workItemId: unknown) => {
        const azure = await getAzureConnectionWithSecret(user.id, null);
        if (!azure || azure.status === 'disconnected') return null;
        return core.getWorkItemDevelopmentLinks(azure.organization, azure.personal_access_token, workItemId);
      },
    });
    if (githubResult.handled) {
      res.status(200).json(githubResult.result);
      return;
    }

    const connection = await getAzureConnectionWithSecret(user.id, null);
    organization = connection?.organization ?? null;
    if (!connection || connection.status === 'disconnected') {
      throw new ApiError(404, 'Azure DevOps no está configurado para este usuario.');
    }

    const result = await core.handleCodeAgentRoute({
      route,
      method,
      query: req.query,
      body: req.body,
      organization: connection.organization,
      pat: connection.personal_access_token,
    });

    res.status(200).json(result);
  } catch (error: unknown) {
    // PAT rechazado por Azure: se marca la conexión como vencida (como en Serenity).
    if (error instanceof core.CodeAgentError && (error as any).status === 401 && userId && String(req.headers['x-code-provider'] || '').toLowerCase() !== 'github') {
      await markAzureConnectionExpired(userId, organization);
      res.status(424).json({ message: AZURE_PAT_EXPIRED_MESSAGE, code: 'AZURE_PAT_INVALID' });
      return;
    }
    const normalized = toErrorResponse(toApiError(error));
    res.status(normalized.status).json(normalized.body);
  }
}

function toApiError(error: unknown): unknown {
  if (error instanceof core.CodeAgentError) {
    return new ApiError((error as any).status, (error as Error).message);
  }
  return error;
}

function normalizePath(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s)).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.length > 0) {
    return raw.split('/').filter(Boolean);
  }
  return [];
}
