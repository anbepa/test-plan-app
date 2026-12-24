/** Conexión del usuario con Azure DevOps: consultar, guardar, validar y quitar. */
import { ApiError } from '../_core/errors';
import type { AzureConnection, AzureConnectionGateway } from '../_core/ports';

export interface AzureConnectionDeps {
  connections: AzureConnectionGateway;
  /** Falla con ApiError si Azure rechaza el token. */
  checkToken(organization: string, token: string): Promise<void>;
  normalizeOrganization(raw: string): string;
  tokenHint(token: string): string;
}

const summary = (c: AzureConnection) => ({
  id: c.id,
  organization: c.organization,
  status: c.status,
  tokenHint: c.token_hint,
  lastValidatedAt: c.last_validated_at,
});

/** `rawOrganization`: `null` si no viene; si viene (aunque vacía) se valida. */
export async function getConnection(deps: AzureConnectionDeps, userId: string, rawOrganization: string | null) {
  const organization = rawOrganization === null ? null : deps.normalizeOrganization(rawOrganization);
  const connection = await deps.connections.find(userId, organization);
  return connection && { ...summary(connection), updatedAt: connection.updated_at };
}

export async function saveConnection(
  deps: AzureConnectionDeps,
  userId: string,
  input: { organization: string; token: string },
) {
  const organization = deps.normalizeOrganization(input.organization);
  const token = input.token.trim();
  if (!token) throw new ApiError(400, 'El PAT es obligatorio para guardar la conexión.');
  await deps.checkToken(organization, token);
  const saved = summary(await deps.connections.save(userId, organization, token));
  return { ...saved, tokenHint: saved.tokenHint || deps.tokenHint(token) };
}

export async function removeConnection(deps: AzureConnectionDeps, userId: string, rawOrganization: string | null) {
  if (rawOrganization === null) throw new ApiError(400, 'Debes indicar la organización para desconectar.');
  await deps.connections.remove(userId, deps.normalizeOrganization(rawOrganization));
  return { success: true };
}

export async function validateConnection(
  deps: Pick<AzureConnectionDeps, 'connections' | 'checkToken' | 'normalizeOrganization'>,
  userId: string,
  rawOrganization: string,
) {
  const organization = rawOrganization ? deps.normalizeOrganization(rawOrganization) : null;
  const connection = await deps.connections.findWithSecret(userId, organization);
  if (!connection) throw new ApiError(404, 'Azure DevOps no está configurado para tu usuario.');

  try {
    await deps.checkToken(connection.organization, connection.personal_access_token);
    await deps.connections.updateStatus(userId, connection.organization, 'connected');
  } catch (error: unknown) {
    const status = error instanceof ApiError && error.status === 401 ? 'invalid' : 'expired';
    await deps.connections.updateStatus(userId, connection.organization, status);
    throw error;
  }

  return {
    id: connection.id,
    organization: connection.organization,
    status: 'connected',
    tokenHint: connection.token_hint,
    lastValidatedAt: new Date().toISOString(),
  };
}

export const AZURE_PAT_EXPIRED_MESSAGE =
  'El PAT de Azure DevOps está vencido o fue revocado. Genera uno nuevo y actualízalo en Configuración > Azure DevOps.';
export const AZURE_PAT_FORBIDDEN_MESSAGE =
  'El PAT de Azure DevOps no tiene permiso para esta acción. Revisa sus permisos y actualízalo en Configuración > Azure DevOps.';

/** Marca como vencida la conexión de Azure DevOps del usuario (best-effort). */
export async function markConnectionExpired(
  connections: AzureConnectionGateway,
  userId: string,
  organization?: string | null,
): Promise<void> {
  try {
    const connection = await connections.find(userId, organization ?? null);
    if (connection?.organization && connection.status === 'connected') {
      await connections.updateStatus(userId, connection.organization, 'expired');
    }
  } catch (err) {
    console.warn('[azure-devops] No se pudo marcar la conexión como vencida:', err);
  }
}

const patRejected = (message: string, code: string) =>
  new ApiError(424, message, null, { error: message, message, code });

/**
 * Azure DevOps rechazó el PAT. 401 = vencido o revocado (marca la conexión para que Configuración lo
 * muestre); 403 = sin permiso. Lanza 424 y no 401 para que la app no lo confunda con su propia sesión.
 */
export async function rejectAzurePat(
  connections: AzureConnectionGateway,
  azureStatus: number,
  userId: string,
  organization?: string | null,
): Promise<never> {
  if (azureStatus === 401) {
    await markConnectionExpired(connections, userId, organization);
    throw patRejected(AZURE_PAT_EXPIRED_MESSAGE, 'AZURE_PAT_INVALID');
  }
  throw patRejected(AZURE_PAT_FORBIDDEN_MESSAGE, 'AZURE_PAT_FORBIDDEN');
}

/** true si el error es el rechazo del PAT por Azure (401 lanzado por las utilidades de Azure). */
export function isAzurePatRejection(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && /\bPAT\b/.test(error.message);
}
