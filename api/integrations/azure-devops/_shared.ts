import fetch from 'node-fetch';
import { azureConnections } from '../../_adapters/supabase/azure-connections';
import { markConnectionExpired, rejectAzurePat as rejectPat } from '../../_usecases/azure-connection';
import { ApiError } from '../../_session';

export {
  ApiError,
  type AuthenticatedUser,
  getAuthenticatedUser,
  getAuthTokenFromRequest,
  getSupabaseClients,
  toErrorResponse,
} from '../../_session';
export {
  disconnectAzureConnection,
  getAzureConnection,
  getAzureConnectionWithSecret,
  updateAzureConnectionStatus,
  upsertAzureConnection,
} from '../../_adapters/supabase/azure-connections';
export { getUserGithubToken } from '../../_adapters/supabase/github-repos-connections';
export {
  AZURE_PAT_EXPIRED_MESSAGE,
  AZURE_PAT_FORBIDDEN_MESSAGE,
  isAzurePatRejection,
} from '../../_usecases/azure-connection';

export interface AzureImportedUserStory {
  id: number;
  title: string;
  nodeName: string;
  sprint: string;
  description: string;
  acceptanceCriteria: string;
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

/** Marca como vencida la conexión de Azure DevOps del usuario (best-effort). */
export function markAzureConnectionExpired(userId: string, organization?: string | null): Promise<void> {
  return markConnectionExpired(azureConnections, userId, organization);
}

/**
 * Azure DevOps rechazó el PAT: con 401 marca la conexión como vencida. Lanza `ApiError` 424 con el
 * cuerpo de siempre (`{ error, message, code }`) para que la app no lo confunda con su sesión.
 */
export function rejectAzurePat(azureStatus: number, userId: string, organization?: string | null): Promise<never> {
  return rejectPat(azureConnections, azureStatus, userId, organization);
}
