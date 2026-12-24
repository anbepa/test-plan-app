/** Reglas puras de los campos de un work item: menciones a otras HU y campos adicionales (sin red). */

const HU_MARKER_REGEX = /<span data-azure-hu="([^"]*)"[^>]*>([\s\S]*?)<\/span>/g;

/** IDs de HU marcados en el HTML (`<span data-azure-hu="ID">`), sin repetir y solo los válidos. */
export function mentionedHuIds(html: string): string[] {
  return Array.from(
    new Set(
      Array.from(html.matchAll(HU_MARKER_REGEX))
        .map((m) => m[1].trim())
        .filter((id) => /^\d{1,10}$/.test(id) && Number(id) > 0),
    ),
  );
}

/**
 * Reemplaza cada <span data-azure-hu="ID">…</span> por la mención de Azure DevOps (la misma que se
 * crea al escribir #ID en el editor). Solo se enlazan los IDs de `projects` (ID → proyecto); el resto
 * queda como texto, sin enlace roto.
 */
export function applyHuMentions(html: string, organization: string, projects: Map<string, string>): string {
  return html.replace(HU_MARKER_REGEX, (_match, rawId: string, inner: string) => {
    const id = String(rawId).trim();
    const project = projects.get(id);
    if (!project) return inner;
    const href = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_workitems/edit/${id}/`;
    return `<a href="${href}" data-vss-mention="version:1.0">#${id}</a>`;
  });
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
