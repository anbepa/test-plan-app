/** Conexión del usuario con GitHub Copilot: consultar, preferencias, validar, quitar, modelos y acceso al chat. */
import { ApiError } from '../_core/errors';
import {
  type AuthenticatedUser,
  type CopilotConnection,
  type CopilotConnectionGateway,
  EFFORTS_KEY,
  type ModelEffortsGateway,
} from '../_core/ports';

export interface ModelListing {
  models: unknown[];
  source: string;
  error?: string;
}

export interface CopilotConnectionDeps {
  connections: CopilotConnectionGateway;
  efforts: ModelEffortsGateway;
  /** Falla con ApiError si GitHub rechaza el token. */
  validateToken(token: string): Promise<void>;
  /** Falla con ApiError si la cuenta no tiene Copilot. */
  assertAccess(token: string): Promise<void>;
  listModels(token: string): Promise<ModelListing>;
}

export function toConnectionView(row: CopilotConnection | null, fallbackHint?: string) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    enabled: !!row.enabled,
    selectedModel: row.selected_model || null,
    tokenHint: row.token_hint || fallbackHint || '',
    lastValidatedAt: row.last_validated_at || null,
    updatedAt: row.updated_at || null,
  };
}

// ---- Esfuerzo de razonamiento por modelo -----------------------------------

/** Niveles que conoce el SDK. Cada modelo admite solo algunos (`GithubModelInfo.efforts`). */
const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Tokens de más que necesita cada nivel para razonar antes de escribir. "medium" es el que usa Copilot si no se elige. */
const REASONING_ROOM: Record<string, number> = { medium: 8_000, high: 20_000, xhigh: 32_000, max: 48_000 };

/** Razonar gasta el mismo tope que la respuesta: sin este margen, con niveles altos llega cortada. */
export function outputLimit(maxTokens: number, effort = 'medium'): number {
  return maxTokens + (REASONING_ROOM[effort] ?? 0);
}

/** Id del modelo → nivel elegido. Sin nivel guardado, el modelo usa su predeterminado. */
export type ModelEfforts = Record<string, string>;

/** Va en los datos del usuario: llega con su sesión, sin otra consulta. */
export function readEfforts(user: AuthenticatedUser): ModelEfforts {
  const saved = user.metadata?.[EFFORTS_KEY];
  if (!saved || typeof saved !== 'object') return {};
  return Object.fromEntries(Object.entries(saved).filter(([, level]) => EFFORT_LEVELS.includes(level)));
}

export async function saveModelEffort(
  deps: Pick<CopilotConnectionDeps, 'efforts'>,
  user: AuthenticatedUser,
  model: string,
  level: string,
): Promise<void> {
  if (!EFFORT_LEVELS.includes(level)) throw new ApiError(400, 'El nivel de esfuerzo no es válido.');
  await deps.efforts.save(user.id, { ...readEfforts(user), [model]: level });
}

// ---- Conexión ---------------------------------------------------------------

export async function getConnection(deps: CopilotConnectionDeps, userId: string) {
  return toConnectionView(await deps.connections.find(userId));
}

export async function savePreferences(
  deps: CopilotConnectionDeps,
  user: AuthenticatedUser,
  input: { enabled: boolean | null; selectedModel: string | null; effort: string | null },
) {
  if (input.selectedModel && input.effort) await saveModelEffort(deps, user, input.selectedModel, input.effort);
  const row = await deps.connections.save(user.id, {
    token: null,
    enabled: input.enabled,
    selectedModel: input.selectedModel,
    status: null,
  });
  return toConnectionView(row);
}

export async function validateConnection(deps: CopilotConnectionDeps, userId: string) {
  const secret = await deps.connections.findWithSecret(userId);
  if (!secret || !secret.token) {
    throw new ApiError(404, 'GitHub Models no está configurado para tu usuario.');
  }
  try {
    await deps.validateToken(secret.token);
    await deps.connections.updateStatus(userId, 'connected');
    return toConnectionView(await deps.connections.find(userId));
  } catch (validationError: any) {
    const status = validationError?.status === 401 ? 'invalid' : 'expired';
    await deps.connections.updateStatus(userId, status);
    throw validationError;
  }
}

export async function removeConnection(deps: CopilotConnectionDeps, userId: string) {
  await deps.connections.remove(userId);
  return { success: true };
}

export async function listModels(deps: CopilotConnectionDeps, user: AuthenticatedUser) {
  const secret = await deps.connections.findWithSecret(user.id);
  if (!secret || !secret.token) {
    throw new ApiError(404, 'Conecta primero con GitHub para listar los modelos.');
  }
  const listing = await deps.listModels(secret.token);
  return {
    models: listing.models,
    source: listing.source,
    error: listing.error,
    selectedModel: secret.selected_model || null,
    efforts: readEfforts(user),
  };
}

/** GitHub autorizó el inicio de sesión: valida el token, exige Copilot y lo guarda. */
export async function completeDeviceLogin(
  deps: CopilotConnectionDeps,
  userId: string,
  token: string,
  input: { enabled: boolean; selectedModel: string | null },
) {
  await deps.validateToken(token);
  await deps.assertAccess(token);
  const row = await deps.connections.save(userId, {
    token,
    enabled: input.enabled,
    selectedModel: input.selectedModel,
    status: 'connected',
  });
  return { pending: false, connection: toConnectionView(row) };
}

/** Token y preferencias para el chat; falla si no hay conexión o el usuario apagó Copilot como proveedor. */
export async function chatAccess(deps: CopilotConnectionDeps, user: AuthenticatedUser) {
  const secret = await deps.connections.findWithSecret(user.id);
  if (!secret || !secret.token) {
    throw new ApiError(404, 'GitHub Models no está configurado para tu usuario.');
  }
  if (!secret.enabled) {
    throw new ApiError(409, 'GitHub Models está deshabilitado como proveedor.');
  }
  return { token: secret.token, selectedModel: secret.selected_model, efforts: readEfforts(user) };
}
