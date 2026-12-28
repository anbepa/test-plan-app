import { VercelRequest, VercelResponse } from '@vercel/node';
import { copilotConnections } from '../../_adapters/supabase/copilot-connections';
import { modelEfforts } from '../../_adapters/supabase/model-efforts';
import {
  chatAccess,
  completeDeviceLogin,
  type CopilotConnectionDeps,
  getConnection,
  listModels as listModelsFor,
  removeConnection,
  savePreferences,
  validateConnection,
} from '../../_usecases/copilot-connection';
import {
  ApiError,
  assertCopilotAccess,
  buildModelChain,
  deviceStart,
  devicePoll,
  getAuthenticatedUser,
  listGithubModels,
  pinAutoChoice,
  toErrorResponse,
  validateGithubToken,
} from './_shared';
import { answerChat, withDirectFallback } from './_chat';
import { listSdkModels, readQuota, sdkChat } from './_sdk-engine';

/**
 * Router catch-all consolidado para GitHub Models.
 * Reúne en una sola Serverless Function los antiguos endpoints:
 *   - /api/integrations/github-models/connections              (GET | POST | DELETE)
 *   - /api/integrations/github-models/connections/validate     (POST)
 *   - /api/integrations/github-models/connections/preferences  (POST)
 *   - /api/integrations/github-models/models                   (GET)
 *   - /api/integrations/github-models/device/start             (POST)
 *   - /api/integrations/github-models/device/poll              (POST)
 *
 * Motivo: el plan Hobby de Vercel limita a 12 Serverless Functions.
 * Consolidando estos endpoints en 1 se respeta el límite sin tocar producción.
 * Las rutas públicas NO cambian: el frontend sigue llamando exactamente igual.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const segments = normalizePath(req.query['path']);
    const route = segments.join('/');

    switch (route) {
      case 'connections':
        await handleConnections(req, res);
        return;
      case 'connections/validate':
        await handleValidate(req, res);
        return;
      case 'connections/preferences':
        await handlePreferences(req, res);
        return;
      case 'models':
        await handleModels(req, res);
        return;
      case 'chat':
        await handleChat(req, res);
        return;
      case 'device/start':
        await handleDeviceStart(req, res);
        return;
      case 'device/poll':
        await handleDevicePoll(req, res);
        return;
      default:
        throw new ApiError(404, 'Recurso de GitHub Models no encontrado.');
    }
  } catch (error: unknown) {
    const normalized = toErrorResponse(error);
    res.status(normalized.status).json(normalized.body);
  }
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

const listModels = (token: string) =>
  withDirectFallback(
    () => listSdkModels(token),
    () => listGithubModels(token),
  );

const deps: CopilotConnectionDeps = {
  connections: copilotConnections,
  efforts: modelEfforts,
  validateToken: validateGithubToken,
  assertAccess: (token) => assertCopilotAccess(() => listModels(token)),
  listModels,
};

// ---- /connections ---------------------------------------------------------
async function handleConnections(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method === 'GET') {
    const user = await getAuthenticatedUser(req.headers);
    res.status(200).json(await getConnection(deps, user.id));
    return;
  }
  // POST directo a /connections también gestiona preferencias (retrocompatible),
  // y ?action=validate por si algún cliente lo usara.
  if (req.method === 'POST') {
    const action = typeof req.query['action'] === 'string' ? req.query['action'] : '';
    if (action === 'validate') {
      await handleValidate(req, res);
    } else {
      await handlePreferences(req, res);
    }
    return;
  }
  if (req.method === 'DELETE') {
    const user = await getAuthenticatedUser(req.headers);
    res.status(200).json(await removeConnection(deps, user.id));
    return;
  }
  res.status(405).json({ message: 'Método no permitido.' });
}

async function handlePreferences(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ message: 'Método no permitido.' });
    return;
  }
  const user = await getAuthenticatedUser(req.headers);
  const body = req.body || {};
  const view = await savePreferences(deps, user, {
    enabled: typeof body.enabled === 'boolean' ? body.enabled : null,
    selectedModel: body.selectedModel ? String(body.selectedModel) : null,
    effort: body.effort ? String(body.effort) : null,
  });
  res.status(200).json(view);
}

async function handleValidate(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ message: 'Método no permitido.' });
    return;
  }
  const user = await getAuthenticatedUser(req.headers);
  res.status(200).json(await validateConnection(deps, user.id));
}

// ---- /models --------------------------------------------------------------

async function handleModels(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ message: 'Método no permitido.' });
    return;
  }
  const user = await getAuthenticatedUser(req.headers);
  if (req.query['quota'] === '1') {
    const secret = await deps.connections.findWithSecret(user.id);
    if (!secret?.token) throw new ApiError(404, 'Sin conexión de Copilot.');
    res.status(200).json(await readQuota(secret.token));
    return;
  }
  res.status(200).json(await listModelsFor(deps, user));
}

// ---- /device/start --------------------------------------------------------
async function handleDeviceStart(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ message: 'Método no permitido.' });
    return;
  }
  // Exige sesión válida (identidad del usuario).
  await getAuthenticatedUser(req.headers);

  const dev = await deviceStart();
  res.status(200).json({
    deviceCode: dev.deviceCode,
    userCode: dev.userCode,
    verificationUri: dev.verificationUri,
    expiresIn: dev.expiresIn,
    interval: dev.interval,
  });
}

// ---- /device/poll ---------------------------------------------------------
async function handleDevicePoll(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ message: 'Método no permitido.' });
    return;
  }

  const user = await getAuthenticatedUser(req.headers);
  const body = req.body || {};
  const deviceCode = String(body.deviceCode || '').trim();
  if (!deviceCode) {
    throw new ApiError(400, 'Falta el deviceCode.');
  }

  const result = await devicePoll(deviceCode);
  if (result.pending) {
    res.status(202).json({ pending: true, slowDown: !!result.slowDown });
    return;
  }

  // Autorizado: validar y persistir el token del usuario.
  const login = await completeDeviceLogin(deps, user.id, result.accessToken as string, {
    enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
    selectedModel: body.selectedModel ? String(body.selectedModel) : null,
  });
  res.status(200).json(login);
}

// ---- /chat ----------------------------------------------------------------
// Proxy de inferencia. El frontend envía { messages, temperature, max_tokens,
// response_format?, model? }. El backend resuelve el token del vault y el
// modelo seleccionado por el usuario, y llama a GitHub Models.
async function handleChat(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ message: 'Método no permitido.' });
    return;
  }

  const user = await getAuthenticatedUser(req.headers);
  // Respeta el interruptor "Usar GitHub Models como proveedor".
  const access = await chatAccess(deps, user);

  const body = req.body || {};
  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages || messages.length === 0) {
    throw new ApiError(400, 'Faltan los mensajes para la inferencia.');
  }

  // El modelo efectivo: el que mande el cliente o el seleccionado en la conexión.
  const chain = buildModelChain(body.model, access.selectedModel);
  await answerChat(
    {
      token: access.token,
      chain: pinAutoChoice(chain, body.auto_model),
      stream: body.stream === true,
      request: {
        messages,
        temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
        max_tokens: typeof body.max_tokens === 'number' ? body.max_tokens : undefined,
        response_format: body.response_format,
        tools: Array.isArray(body.tools) ? body.tools : undefined,
        tool_choice: body.tool_choice,
        stream_options: body.stream_options?.include_usage ? { include_usage: true } : undefined,
        // «Automático» no tiene esfuerzo propio, ni siquiera con el modelo que Copilot ya eligió.
        reasoning_effort: access.efforts[chain[0]],
      },
    },
    res,
    sdkChat,
  );
}
