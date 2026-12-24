import express, { type Request, type Response } from 'express';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import azureConnections from '../api/integrations/azure-devops/connections';
import azureValidate from '../api/integrations/azure-devops/connections/validate';
import azureDevops from '../api/integrations/azure-devops/devops/[...path]';
import workItems from '../api/integrations/azure-devops/work-items';
import workItemsImport from '../api/integrations/azure-devops/work-items/import';
import codeAgent from '../api/integrations/code-agent/[...path]';
import githubModels from '../api/integrations/github-models/[...path]';
import deepseekProxy from '../api/deepseek-proxy';
import geminiProxy from '../api/gemini-proxy';
import serenityReport from '../api/serenity-report-azure';

type Handler = (req: VercelRequest, res: VercelResponse) => unknown;

const EXACT: Record<string, Handler> = {
  '/api/deepseek-proxy': deepseekProxy as Handler,
  '/api/gemini-proxy': geminiProxy as Handler,
  '/api/serenity-report-azure': serenityReport as Handler,
  '/api/integrations/azure-devops/connections': azureConnections,
  '/api/integrations/azure-devops/connections/validate': azureValidate,
  '/api/integrations/azure-devops/work-items': workItems,
  '/api/integrations/azure-devops/work-items/import': workItemsImport,
};
const PREFIXES: Record<string, Handler> = {
  '/api/integrations/azure-devops/work-items': workItems,
  '/api/integrations/azure-devops/devops': azureDevops,
  '/api/integrations/code-agent': codeAgent,
  '/api/integrations/github-models': githubModels,
};

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => void res.json({ status: 'UP' }));
  app.use(express.json({ limit: process.env['API_BODY_LIMIT'] || '50mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
  });
  const mount = (handler: Handler) => async (req: Request, res: Response) => {
    const rest = req.params as Record<string, string>;
    if (rest['0']) (req.query as Record<string, unknown>)['path'] = rest['0'].split('/').filter(Boolean);
    try {
      await handler(req as unknown as VercelRequest, res as unknown as VercelResponse);
    } catch (error) {
      console.error('[API]', (error as Error)?.message);
      if (!res.headersSent) res.status(500).json({ message: 'Error interno del servidor.' });
    }
  };
  for (const [path, handler] of Object.entries(EXACT)) app.all(path, mount(handler));
  for (const [path, handler] of Object.entries(PREFIXES)) app.all(`${path}/*`, mount(handler));
  app.use('/api', (_req, res) => void res.status(404).json({ message: 'Ruta no encontrada.' }));
  return app;
}
