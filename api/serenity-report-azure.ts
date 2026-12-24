/** Reporte Serenity generado por un release de Azure DevOps. Errores con `{ error }`. */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { azureConnections } from './_adapters/supabase/azure-connections';
import { fileStorage } from './_adapters/supabase/file-storage';
import { serenityReports } from './_adapters/supabase/serenity-reports';
import { pollReport, type SerenityReportDeps, signReportLink, startReport } from './_usecases/serenity-report';
import { ApiError, getAuthenticatedUser } from './integrations/azure-devops/_shared';
import { resolveAzureSerenityRuntimeConfig } from './integrations/serenity/_shared';

export { parseStorageObjectUrl } from './_usecases/serenity-report';

const deps: SerenityReportDeps = {
  reports: serenityReports,
  storage: fileStorage,
  connections: azureConnections,
  fetch: (input, init) => fetch(input, init),
};

const query = (req: VercelRequest) => req.query as Record<string, string>;

/**
 * GET ?releaseId=&jobId= (estado) · GET ?action=sign&reportId= (enlace vigente) · POST (iniciar).
 * Todas validan primero la sesión; con sesión, la configuración global sigue de respaldo.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'GET' && query(req)['action'] === 'sign') {
    return reply(res, '[serenity-report-azure] Error al firmar el reporte:', 'No fue posible obtener el enlace del reporte.', async () => {
      const user = await getAuthenticatedUser(req.headers);
      return signReportLink(deps, user.id, String(query(req)['reportId'] || '').trim());
    });
  }
  if (req.method === 'GET') {
    return reply(res, '[serenity-report-azure] Error en handlePoll:', 'Error interno del servidor', async () => {
      const user = await getAuthenticatedUser(req.headers);
      const config = await resolveAzureSerenityRuntimeConfig(user.id);
      return pollReport(deps, user.id, config, { releaseId: query(req)['releaseId'], jobId: query(req)['jobId'] });
    });
  }
  if (req.method === 'POST') {
    return reply(res, '[serenity-report-azure] Error fatal:', 'Error interno del servidor', async () => {
      const user = await getAuthenticatedUser(req.headers);
      const config = await resolveAzureSerenityRuntimeConfig(user.id);
      return startReport(deps, user.id, config, req.body);
    });
  }
  return res.status(405).json({ error: 'Method not allowed.' });
}

/** Responde en JSON; los errores van como `{ error }` con su código, o 500 con `fallback`. */
async function reply(res: VercelResponse, log: string, fallback: string, work: () => Promise<unknown>) {
  try {
    return res.status(200).json(await work());
  } catch (error: unknown) {
    if (error instanceof ApiError) return res.status(error.status).json(error.body ?? { error: error.message });
    console.error(log, error);
    return res.status(500).json({ error: fallback });
  }
}
