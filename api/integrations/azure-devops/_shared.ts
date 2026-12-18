import { createClient, SupabaseClient } from '@supabase/supabase-js';
import fetch from 'node-fetch';

interface AzureConnectionRecord {
  id: string;
  organization: string;
  status: 'connected' | 'invalid' | 'expired' | 'disconnected';
  token_hint: string;
  last_validated_at: string | null;
  updated_at: string | null;
}

interface AzureSecretRecord extends AzureConnectionRecord {
  personal_access_token: string;
  secret_id: string;
}

export interface AzureImportedUserStory {
  id: number;
  title: string;
  nodeName: string;
  sprint: string;
  description: string;
  acceptanceCriteria: string;
}

export interface AuthenticatedUser {
  id: string;
  email?: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Variable de entorno faltante: ${name}`);
  }

  return value;
}

export function getSupabaseClients(): { authClient: SupabaseClient; adminClient: SupabaseClient } {
  const supabaseUrl = requiredEnv('SUPABASE_URL');
  const anonKey = process.env['SUPABASE_ANON_KEY'] || process.env['SUPABASE_KEY'] || requiredEnv('SUPABASE_ANON_KEY');
  const serviceRoleKey =
    process.env['SUPABASE_SERVICE_ROLE_KEY'] ||
    process.env['SUPABASE_SERVICE_KEY'] ||
    requiredEnv('SUPABASE_SERVICE_ROLE_KEY');

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });

  return { authClient, adminClient };
}

export function getAuthTokenFromRequest(headers: Record<string, string | string[] | undefined>): string {
  const authorization = headers['authorization'];
  const rawValue = Array.isArray(authorization) ? authorization[0] : authorization;

  if (!rawValue) {
    throw new ApiError(401, 'No autorizado. Inicia sesión nuevamente.');
  }

  const [type, token] = rawValue.split(' ');
  if (type?.toLowerCase() !== 'bearer' || !token) {
    throw new ApiError(401, 'Token de autorización inválido.');
  }

  return token.trim();
}

export async function getAuthenticatedUser(
  headers: Record<string, string | string[] | undefined>,
): Promise<AuthenticatedUser> {
  const token = getAuthTokenFromRequest(headers);
  const { authClient } = getSupabaseClients();

  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data.user) {
    throw new ApiError(401, 'Sesión inválida o expirada. Inicia sesión nuevamente.');
  }

  return {
    id: data.user.id,
    email: data.user.email,
  };
}

export function normalizeOrganization(input: string): string {
  const raw = (input || '').trim();
  if (!raw) {
    throw new ApiError(400, 'La organización de Azure DevOps es obligatoria.');
  }

  const withoutProtocol = raw.replace(/^https?:\/\//i, '');
  const withoutDomain = withoutProtocol.replace(/^dev\.azure\.com\//i, '');
  const normalized = withoutDomain.split('/')[0].trim();

  if (!normalized) {
    throw new ApiError(400, 'La organización de Azure DevOps no es válida.');
  }

  return normalized;
}

export function maskTokenHint(personalAccessToken: string): string {
  const lastFour = personalAccessToken.slice(-4).toUpperCase();
  return `••••${lastFour || '----'}`;
}

export function buildAzureBaseUrl(organization: string): string {
  return `https://dev.azure.com/${encodeURIComponent(organization)}`;
}

export async function validateAzureConnection(organization: string, personalAccessToken: string): Promise<void> {
  const baseUrl = buildAzureBaseUrl(organization);
  const endpoint = `${baseUrl}/_apis/projects?$top=1&api-version=7.1`;
  await azureGet(endpoint, personalAccessToken);
}

export async function importAzureUserStory(
  organization: string,
  personalAccessToken: string,
  userStoryId: number,
): Promise<AzureImportedUserStory> {
  const baseUrl = buildAzureBaseUrl(organization);
  const endpoint = `${baseUrl}/_apis/wit/workitems/${userStoryId}?fields=System.Title,System.Description,System.NodeName,Microsoft.VSTS.Common.AcceptanceCriteria,System.IterationLevel3&api-version=7.1`;

  const payload = await azureGet(endpoint, personalAccessToken);

  const fields = payload?.fields ?? {};
  const cleanedDescription = cleanHtmlContent(String(fields['System.Description'] || ''));
  const cleanedAcceptanceCriteria = cleanHtmlContent(String(fields['Microsoft.VSTS.Common.AcceptanceCriteria'] || ''));

  if (!cleanedDescription) {
    throw new ApiError(422, 'La HU importada no contiene descripción válida.');
  }

  if (!cleanedAcceptanceCriteria) {
    throw new ApiError(422, 'La HU importada no contiene criterios de aceptación válidos.');
  }

  return {
    id: Number(payload?.id || userStoryId),
    title: String(fields['System.Title'] || '').trim(),
    nodeName: String(fields['System.NodeName'] || '').trim(),
    sprint: String(fields['System.IterationLevel3'] || '').trim(),
    description: cleanedDescription,
    acceptanceCriteria: cleanedAcceptanceCriteria,
  };
}

async function azureGet(url: string, personalAccessToken: string): Promise<any> {
  const timeoutMs = Number(process.env['AZURE_DEVOPS_TIMEOUT_MS'] || 12000);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const basicToken = Buffer.from(`:${personalAccessToken}`).toString('base64');

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${basicToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal as any,
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 401) {
        throw new ApiError(401, 'PAT inválido, vencido o revocado.');
      }
      if (response.status === 403) {
        throw new ApiError(403, 'No tienes permisos para consultar Azure DevOps.');
      }
      if (response.status === 404) {
        throw new ApiError(404, 'La Historia de Usuario no existe en Azure DevOps.');
      }

      throw new ApiError(502, 'No fue posible consultar Azure DevOps en este momento.');
    }

    return data;
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('aborted')) {
      throw new ApiError(504, 'La consulta a Azure DevOps excedió el tiempo de espera.');
    }

    throw new ApiError(502, 'Error de conexión con Azure DevOps.');
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function upsertAzureConnection(
  userId: string,
  organization: string,
  personalAccessToken: string,
  status: AzureConnectionRecord['status'] = 'connected',
): Promise<AzureConnectionRecord> {
  const { adminClient } = getSupabaseClients();

  const { data, error } = await adminClient.rpc('azure_upsert_connection', {
    p_user_id: userId,
    p_organization: organization,
    p_personal_access_token: personalAccessToken,
    p_status: status,
  });

  if (error) {
    console.error('[AZURE][UPSERT_CONNECTION][RPC_ERROR]', {
      code: error.code,
      message: error.message,
      details: error.details,
      hint: error.hint,
    });
    throw new ApiError(500, 'Error al crear o actualizar el secreto de Azure DevOps.', {
      source: 'supabase-rpc:azure_upsert_connection',
      code: error.code,
      details: error.details,
      hint: error.hint,
      message: error.message,
    });
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id) {
    throw new ApiError(500, 'No se pudo guardar la conexión de Azure DevOps.');
  }

  return row as AzureConnectionRecord;
}

export async function getAzureConnection(
  userId: string,
  organization?: string | null,
): Promise<AzureConnectionRecord | null> {
  const { adminClient } = getSupabaseClients();

  const { data, error } = await adminClient.rpc('azure_get_connection', {
    p_user_id: userId,
    p_organization: organization || null,
  });

  if (error) {
    throw new ApiError(500, 'Error al consultar la conexión de Azure DevOps.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

export async function getAzureConnectionWithSecret(
  userId: string,
  organization?: string | null,
): Promise<AzureSecretRecord | null> {
  const { adminClient } = getSupabaseClients();

  const { data, error } = await adminClient.rpc('azure_get_connection_secret', {
    p_user_id: userId,
    p_organization: organization || null,
  });

  if (error) {
    throw new ApiError(500, 'Error al consultar el secreto de Azure DevOps.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

export async function updateAzureConnectionStatus(
  userId: string,
  organization: string,
  status: AzureConnectionRecord['status'],
): Promise<void> {
  const { adminClient } = getSupabaseClients();

  const { error } = await adminClient.rpc('azure_update_connection_status', {
    p_user_id: userId,
    p_organization: organization,
    p_status: status,
  });

  if (error) {
    throw new ApiError(500, 'No se pudo actualizar el estado de la conexión.');
  }
}

export async function disconnectAzureConnection(userId: string, organization: string): Promise<void> {
  const { adminClient } = getSupabaseClients();

  const { error } = await adminClient.rpc('azure_disconnect_connection', {
    p_user_id: userId,
    p_organization: organization,
  });

  if (error) {
    throw new ApiError(500, 'No se pudo eliminar la conexión de Azure DevOps.');
  }
}

/**
 * Convierte el HTML de Azure Boards a texto legible conservando la estructura:
 * listas anidadas (con sangría), tablas (como tabla markdown) e imágenes
 * (como marcador, para que la IA sepa que hay información no visible).
 */
export function cleanHtmlContent(inputHtml: string): string {
  if (!inputHtml || !inputHtml.trim()) {
    return '';
  }

  const withTables = inputHtml.replace(
    /<\s*table\b[^>]*>([\s\S]*?)<\s*\/\s*table\s*>/gi,
    (_, table: string) => `\n${htmlTableToMarkdown(table)}\n`,
  );

  const listStack: { ordered: boolean; index: number }[] = [];
  const normalizedHtml = withTables
    .replace(/<\s*img\b[^>]*>/gi, '\n[Imagen en la HU]\n')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|h[1-6])\s*>/gi, '\n')
    .replace(/<\s*(\/)?\s*(ul|ol|li)\b[^>]*>/gi, (_, closing: string, tag: string) => {
      const name = tag.toLowerCase();
      if (name === 'li') {
        if (closing) return '\n';
        const list = listStack[listStack.length - 1];
        const indent = '  '.repeat(Math.max(0, listStack.length - 1));
        if (!list) return '\n- ';
        list.index += 1;
        return `\n${indent}${list.ordered ? `${list.index}.` : '-'} `;
      }
      if (closing) listStack.pop();
      else listStack.push({ ordered: name === 'ol', index: 0 });
      return '\n';
    });

  const withoutTags = normalizedHtml.replace(/<[^>]*>/g, ' ');
  const decoded = decodeHtmlEntities(withoutTags);

  return (
    decoded
      .replace(/\u00A0/g, ' ')
      .replace(/\t/g, ' ')
      .split('\n')
      // Conserva la sangría inicial (listas anidadas) y colapsa el resto de espacios.
      .map((line) => {
        const indent = line.match(/^ */)?.[0] || '';
        const text = line.trim().replace(/[ ]{2,}/g, ' ');
        return text ? (/^(-|\d+\.) /.test(text) ? indent + text : text) : '';
      })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      // Ítems de lista consecutivos, sin línea en blanco entre ellos.
      .replace(/(^|\n)( *(?:-|\d+\.) [^\n]*)\n\n(?= *(?:-|\d+\.) )/g, '$1$2\n')
      .replace(/(^|\n)( *(?:-|\d+\.) [^\n]*)\n\n(?= *(?:-|\d+\.) )/g, '$1$2\n')
      .trim()
  );
}

function htmlTableToMarkdown(tableHtml: string): string {
  const rows = [...tableHtml.matchAll(/<\s*tr\b[^>]*>([\s\S]*?)<\s*\/\s*tr\s*>/gi)]
    .map(([, row]) =>
      [...row.matchAll(/<\s*t[hd]\b[^>]*>([\s\S]*?)<\s*\/\s*t[hd]\s*>/gi)].map(([, cell]) =>
        decodeHtmlEntities(cell.replace(/<\s*br\s*\/?\s*>/gi, ' ').replace(/<[^>]*>/g, ' '))
          .replace(/\u00A0/g, ' ')
          .replace(/\s+/g, ' ')
          .replace(/\|/g, '/')
          .trim(),
      ),
    )
    .filter((cells) => cells.some(Boolean));

  if (!rows.length) return '';
  const width = Math.max(...rows.map((cells) => cells.length));
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] || '').join(' | ')} |`;
  return [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n');
}

function decodeHtmlEntities(value: string): string {
  const namedMap: Record<string, string> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
  };

  return value
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&([a-zA-Z]+);/g, (match, name) => namedMap[name] ?? match);
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly debug: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function toErrorResponse(error: unknown): {
  status: number;
  body: { message: string; debug?: Record<string, unknown> };
} {
  if (error instanceof ApiError) {
    const body: { message: string; debug?: Record<string, unknown> } = { message: error.message };
    if (process.env['NODE_ENV'] !== 'production' && error.debug) {
      body.debug = error.debug;
    }

    return {
      status: error.status,
      body,
    };
  }

  return {
    status: 500,
    body: { message: 'Error interno del servidor.' },
  };
}

export const AZURE_PAT_EXPIRED_MESSAGE =
  'El PAT de Azure DevOps está vencido o fue revocado. Genera uno nuevo y actualízalo en Configuración > Azure DevOps.';
export const AZURE_PAT_FORBIDDEN_MESSAGE =
  'El PAT de Azure DevOps no tiene permiso para esta acción. Revisa sus permisos y actualízalo en Configuración > Azure DevOps.';

/** Marca como vencida la conexión de Azure DevOps del usuario (best-effort). */
export async function markAzureConnectionExpired(userId: string, organization?: string | null): Promise<void> {
  try {
    const connection = await getAzureConnection(userId, organization ?? null);
    if (connection?.organization && connection.status === 'connected') {
      await updateAzureConnectionStatus(userId, connection.organization, 'expired');
    }
  } catch (err) {
    console.warn('[azure-devops] No se pudo marcar la conexión como vencida:', err);
  }
}

/**
 * Respuesta uniforme cuando Azure DevOps rechaza el PAT. 401 = vencido o
 * revocado (marca la conexión para que Configuración lo muestre); 403 = sin
 * permiso. Se responde 424 y no 401 para que la app no lo confunda con su
 * propia sesión vencida.
 */
export async function respondAzureAuthFailure(
  res: { status: (code: number) => { json: (body: unknown) => unknown } },
  azureStatus: number,
  userId: string,
  organization?: string | null,
): Promise<void> {
  if (azureStatus === 401) {
    await markAzureConnectionExpired(userId, organization);
    res
      .status(424)
      .json({ error: AZURE_PAT_EXPIRED_MESSAGE, message: AZURE_PAT_EXPIRED_MESSAGE, code: 'AZURE_PAT_INVALID' });
    return;
  }
  res
    .status(424)
    .json({ error: AZURE_PAT_FORBIDDEN_MESSAGE, message: AZURE_PAT_FORBIDDEN_MESSAGE, code: 'AZURE_PAT_FORBIDDEN' });
}

/** true si el error es el rechazo del PAT por Azure (401 lanzado por las utilidades de Azure). */
export function isAzurePatRejection(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && /\bPAT\b/.test(error.message);
}

/**
 * Token de la conexión de GitHub del usuario (Configuración → GitHub, la misma que usa el agente de
 * código). La automatización escribe con él; si no hay, se usa GITHUB_TOKEN del entorno.
 */
export async function getUserGithubToken(userId: string): Promise<{ token?: string; owner?: string; hint?: string }> {
  try {
    const { adminClient } = getSupabaseClients();
    const { data, error } = await adminClient.rpc('github_repos_get_connection_secret', { p_user_id: userId });
    if (error) return {};
    const row = (Array.isArray(data) ? data[0] : data) as {
      token?: string;
      owner?: string;
      token_hint?: string;
      enabled?: boolean;
    } | null;
    if (!row?.token || row.enabled === false) return {};
    return { token: String(row.token).trim(), owner: row.owner, hint: row.token_hint };
  } catch {
    return {};
  }
}
