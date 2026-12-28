/** Planes de prueba de Azure que corresponden a una HU. */
import { azure, orgUrl, resolveProject, type DevopsEnv } from './_devops';

// ─── Planes de prueba (work items) de una HU ────────────────────────────────

/**
 * En la organización, el "plan de pruebas" es un work item (tipo «Plan Evidencia Pruebas»), hijo de
 * la épica, que menciona las HU por id o título en su descripción. No se enlaza a la HU directamente.
 */
export const PLAN_WORK_ITEM_TYPES = ['Plan Evidencia Pruebas', 'Test Plan'];
const PLAN_TYPE = /plan\s+(de\s+)?(evidencia|prueba)|test\s*plan/i;
const MAX_PLAN_CANDIDATES = 400;

interface WitItem {
  id: number;
  fields?: Record<string, unknown>;
  relations?: { rel?: string; url?: string }[];
  _links?: { html?: { href?: string } };
}

const idFromUrl = (url?: string) => Number(url?.match(/workItems\/(\d+)$/i)?.[1]) || 0;
const stripHtml = (html: unknown) =>
  String(html ?? '')
    .replace(/<\s*br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ');
const normalize = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Título sin prefijos de equipo («MYC-», «HU 12 -») para buscarlo dentro de un texto. */
export function huTitleKey(title: string): string {
  return normalize(title.replace(/^\s*([A-Z]{2,6}\s*-|HU\s*#?\d+\s*[-:])\s*/i, ''));
}

/** El párrafo del plan que habla de la HU (después de «HU #id»), para mostrar el alcance. */
export function planScopeFor(description: string, huId: number): string | undefined {
  const text = description.replace(/\n\s*\n/g, '\n');
  const at = text.search(new RegExp(`#?\\b${huId}\\b`));
  if (at < 0) return undefined;
  return text
    .slice(at, at + 500)
    .split(/\n\s*(?=HU\s*#|#\d{5,}|\d+\.\s+[A-ZÁÉÍÓÚ])/)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

async function workItemsBatch(env: DevopsEnv, ids: number[], fields: string[]): Promise<WitItem[]> {
  const out: WitItem[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const data = (await azure(env, `${orgUrl(env)}/_apis/wit/workitemsbatch`, 'POST', {
      ids: ids.slice(i, i + 200),
      fields,
      errorPolicy: 'omit',
    })) as { value?: (WitItem | null)[] };
    out.push(...(data.value ?? []).filter((w): w is WitItem => !!w));
  }
  return out;
}

async function wiqlIds(env: DevopsEnv, query: string): Promise<number[]> {
  try {
    const result = (await azure(env, `${orgUrl(env)}/_apis/wit/wiql?$top=50`, 'POST', { query })) as {
      workItems?: { id: number }[];
    };
    return (result.workItems ?? []).map((w) => w.id);
  } catch {
    return [];
  }
}

/**
 * Planes de prueba (work items) de una HU: busca por id en título y descripción, por el título de la
 * HU en la descripción, entre los hijos de la épica (y demás ancestros) y entre los relacionados.
 */
export async function huTestPlans(env: DevopsEnv, huId: number, rawProject?: string) {
  const hu = (await azure(env, `${orgUrl(env)}/_apis/wit/workitems/${huId}?$expand=relations`)) as WitItem;
  const f = hu.fields ?? {};
  const title = String(f['System.Title'] ?? '');
  const project = rawProject ? await resolveProject(env, rawProject) : String(f['System.TeamProject'] ?? '');
  const related = new Map<number, string>();
  for (const r of hu.relations ?? []) {
    const id = idFromUrl(r.url);
    if (id && r.rel !== 'System.LinkTypes.Hierarchy-Reverse') related.set(id, 'relacionado con la HU');
  }

  // Ancestros (Feature, Épica…) hasta 3 niveles, con sus hijos.
  const ancestors: { id: number; type: string; title: string }[] = [];
  const children = new Map<number, string>();
  let parentId = idFromUrl((hu.relations ?? []).find((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse')?.url);
  for (let level = 0; parentId && level < 3; level++) {
    const parent = (await azure(env, `${orgUrl(env)}/_apis/wit/workitems/${parentId}?$expand=relations`)) as WitItem;
    const pf = parent.fields ?? {};
    const type = String(pf['System.WorkItemType'] ?? '');
    ancestors.push({ id: parent.id, type, title: String(pf['System.Title'] ?? '') });
    for (const r of parent.relations ?? []) {
      const id = idFromUrl(r.url);
      if (id && id !== huId && r.rel === 'System.LinkTypes.Hierarchy-Forward' && !children.has(id))
        children.set(id, `hijo de ${type || 'padre'} ${parent.id}`);
    }
    if (/epic|[eé]pica/i.test(type)) break;
    parentId = idFromUrl((parent.relations ?? []).find((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse')?.url);
  }

  // Búsqueda por texto (id en título/descripción y título de la HU en la descripción).
  const types = PLAN_WORK_ITEM_TYPES.map((t) => `'${t}'`).join(', ');
  const scope = project ? `[System.TeamProject] = '${project.replace(/'/g, "''")}' AND ` : '';
  // Frase del título (con tildes, sin prefijo ni comillas) para la búsqueda de texto completo de Azure.
  const key = title
    .replace(/^\s*([A-Z]{2,6}\s*-|HU\s*#?\d+\s*[-:])\s*/i, '')
    .replace(/['"«»]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .join(' ');
  const [byId, byTitle] = await Promise.all([
    wiqlIds(
      env,
      `SELECT [System.Id] FROM WorkItems WHERE ${scope}[System.WorkItemType] IN (${types}) AND ([System.Title] CONTAINS WORDS '${huId}' OR [System.Description] CONTAINS WORDS '${huId}') ORDER BY [System.ChangedDate] DESC`,
    ),
    key.length >= 12
      ? wiqlIds(
          env,
          `SELECT [System.Id] FROM WorkItems WHERE ${scope}[System.WorkItemType] IN (${types}) AND [System.Description] CONTAINS WORDS '${key}' ORDER BY [System.ChangedDate] DESC`,
        )
      : Promise.resolve([] as number[]),
  ]);

  const candidates = [...new Set([...byId, ...byTitle, ...related.keys(), ...children.keys()])].slice(
    0,
    MAX_PLAN_CANDIDATES,
  );
  const items = candidates.length
    ? await workItemsBatch(env, candidates, [
        'System.Id',
        'System.WorkItemType',
        'System.Title',
        'System.State',
        'System.IterationPath',
        'System.AssignedTo',
        'System.ChangedDate',
        'System.Description',
      ])
    : [];
  const titleKey = huTitleKey(title);
  const idRx = new RegExp(`(^|[^0-9])${huId}([^0-9]|$)`);
  const plans = items
    .filter((w) => PLAN_TYPE.test(String(w.fields?.['System.WorkItemType'] ?? '')))
    .map((w) => {
      const wf = w.fields ?? {};
      const description = stripHtml(wf['System.Description']);
      const planTitle = String(wf['System.Title'] ?? '');
      const reasons: string[] = [];
      if (idRx.test(planTitle)) reasons.push('el título menciona la HU');
      if (idRx.test(description)) reasons.push('la descripción menciona la HU por id');
      if (titleKey.length >= 12 && normalize(description).includes(titleKey))
        reasons.push('la descripción menciona la HU por título');
      if (related.has(w.id)) reasons.push(related.get(w.id)!);
      if (children.has(w.id)) reasons.push(children.get(w.id)!);
      const assigned = wf['System.AssignedTo'] as { displayName?: string } | string | undefined;
      return {
        id: w.id,
        title: planTitle,
        type: String(wf['System.WorkItemType'] ?? ''),
        state: String(wf['System.State'] ?? ''),
        iteration: String(wf['System.IterationPath'] ?? '') || undefined,
        assignedTo: typeof assigned === 'string' ? assigned : assigned?.displayName,
        changed: String(wf['System.ChangedDate'] ?? '') || undefined,
        mentionsHu: reasons.some((r) => r.startsWith('la descripción') || r.startsWith('el título')),
        reasons,
        scope: planScopeFor(description, huId),
        url: `${orgUrl(env)}/_workitems/edit/${w.id}`,
      };
    })
    .sort((a, b) => Number(b.mentionsHu) - Number(a.mentionsHu) || (b.changed || '').localeCompare(a.changed || ''));

  return {
    hu: { id: huId, title, type: String(f['System.WorkItemType'] ?? ''), project },
    ancestors,
    plans,
  };
}
