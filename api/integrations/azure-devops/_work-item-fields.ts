/** Actualización de campos de un work item, con menciones a otras HU. */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { getAuthenticatedUser, getAzureConnectionWithSecret, respondAzureAuthFailure } from './_shared';

export async function handleUpdateFields(req: VercelRequest, res: VercelResponse, workItemId: string): Promise<void> {
  try {
    const user = await getAuthenticatedUser(req.headers);
    const apiVersion = '7.1';
    const connection = await getAzureConnectionWithSecret(user.id, null);

    if (!connection || connection.status === 'disconnected') {
      res.status(404).json({ error: 'Azure DevOps no configurado' });
      return;
    }

    const { title, description } = req.body || {};
    const patchBody: any[] = [];

    if (typeof title === 'string' && title.trim()) {
      patchBody.push({
        op: 'add',
        path: '/fields/System.Title',
        value: title.trim(),
      });
    }

    if (typeof description === 'string' && description.trim()) {
      // Las HUs marcadas en el HTML (data-azure-hu) se convierten en menciones
      // de work item (#ID), que Azure muestra como ficha con título y estado.
      const withMentions = await convertHuMarkersToMentions(
        description.trim(),
        connection.organization,
        connection.personal_access_token,
      );
      patchBody.push({
        op: 'add',
        path: '/fields/System.Description',
        value: withMentions,
      });
    }

    // Campos adicionales (p. ej. Código de Aplicación, EVC/CDE): solo campos
    // personalizados o de proceso; los System.* no se tocan por esta vía.
    const extraFields = sanitizeExtraFields(req.body?.fields);
    if (extraFields === null) {
      res.status(400).json({ error: 'Campos adicionales inválidos' });
      return;
    }
    Object.entries(extraFields).forEach(([ref, value]) => {
      patchBody.push({ op: 'add', path: `/fields/${ref}`, value });
    });

    if (patchBody.length === 0) {
      res.status(400).json({ error: 'No se proporcionaron campos para actualizar' });
      return;
    }

    const patchUrl = `https://dev.azure.com/${encodeURIComponent(connection.organization)}/_apis/wit/workitems/${encodeURIComponent(workItemId)}?api-version=${apiVersion}`;

    const response = await fetch(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Basic ${Buffer.from(`:${connection.personal_access_token}`).toString('base64')}`,
        'Content-Type': 'application/json-patch+json',
        Accept: 'application/json',
      },
      body: JSON.stringify(patchBody),
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        await respondAzureAuthFailure(res, response.status, user.id, connection.organization);
        return;
      }
      throw new Error(`Azure DevOps error: ${response.status}`);
    }

    const result = await response.json();
    res.status(200).json({
      success: true,
      id: result.id,
      rev: result.rev,
      message: `Plan ${workItemId} actualizado correctamente en Azure DevOps`,
    });
  } catch (error: any) {
    console.error('Error updating work item fields:', error);
    res.status(500).json({ error: 'Error actualizando campos en Azure DevOps' });
  }
}

const HU_MARKER_REGEX = /<span data-azure-hu="([^"]*)"[^>]*>([\s\S]*?)<\/span>/g;

/**
 * Reemplaza cada <span data-azure-hu="ID">…</span> por la mención de Azure
 * DevOps (la misma que se crea al escribir #ID en el editor). Solo se enlazan
 * los IDs que existen en Azure; el resto queda como texto, sin enlace roto.
 */
export async function convertHuMarkersToMentions(
  html: string,
  organization: string,
  personalAccessToken: string,
): Promise<string> {
  const ids = Array.from(
    new Set(
      Array.from(html.matchAll(HU_MARKER_REGEX))
        .map((m) => m[1].trim())
        .filter((id) => /^\d{1,10}$/.test(id) && Number(id) > 0),
    ),
  );

  let projects = new Map<string, string>();
  if (ids.length) {
    try {
      projects = await fetchWorkItemProjects(organization, personalAccessToken, ids);
    } catch (error) {
      // Sin validación no se enlaza nada: el plan se envía igual, con texto plano.
      console.warn('[azure-devops] No se pudieron validar las HUs para las menciones:', error);
    }
  }

  return applyHuMentions(html, organization, projects);
}

/** Parte pura (sin red) de la conversión, para poder probarla. */
export function applyHuMentions(html: string, organization: string, projects: Map<string, string>): string {
  return html.replace(HU_MARKER_REGEX, (_match, rawId: string, inner: string) => {
    const id = String(rawId).trim();
    const project = projects.get(id);
    if (!project) return inner;
    const href = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_workitems/edit/${id}/`;
    return `<a href="${href}" data-vss-mention="version:1.0">#${id}</a>`;
  });
}

/** Devuelve ID → proyecto de los work items que existen (los demás se omiten). */
async function fetchWorkItemProjects(
  organization: string,
  personalAccessToken: string,
  ids: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const url = `https://dev.azure.com/${encodeURIComponent(organization)}/_apis/wit/workitems?ids=${chunk.join(',')}&fields=System.Id,System.TeamProject&errorPolicy=omit&api-version=7.1`;
    const response = await fetch(url, {
      headers: {
        Authorization: `Basic ${Buffer.from(`:${personalAccessToken}`).toString('base64')}`,
        Accept: 'application/json',
      },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} al validar work items`);
    const data = (await response.json()) as any;
    for (const item of data?.value || []) {
      const id = item?.id ?? item?.fields?.['System.Id'];
      const project = item?.fields?.['System.TeamProject'];
      if (id && project) result.set(String(id), String(project));
    }
  }
  return result;
}

/** Campos que se pueden escribir además de título y descripción. */
const EXTRA_FIELD_REF = /^(Custom|Microsoft\.VSTS|Bancolombia_Agile)\.[A-Za-z0-9_.-]{1,80}$/;

/** Devuelve los campos válidos, {} si no hay, o null si alguno es inválido. */
export function sanitizeExtraFields(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 20) return null;
  const result: Record<string, string> = {};
  for (const [ref, value] of entries) {
    if (!EXTRA_FIELD_REF.test(ref)) return null;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return null;
    const text = String(value);
    if (text.length > 20000) return null;
    result[ref] = text;
  }
  return result;
}
