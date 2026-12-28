/**
 * Consultas WIQL del Agente de QA: total real (aunque solo se listen algunos), conteo por estado y
 * áreas o sprints escritos por su nombre corto.
 */
import { DevopsError, azure, orgUrl, toSummary, WORK_ITEM_FIELDS, type AzureWorkItem, type DevopsEnv } from './_devops';

/** Work items que se listan como máximo en una consulta. */
export const MAX_WIQL_ITEMS = 50;
/** Hasta este total se cuenta también cuántos hay en cada estado. */
const MAX_COUNTED = 1_000;
/** Ids por petición (límite de la API de work items). */
const BATCH = 200;

export interface WiqlResult {
  items: ReturnType<typeof toSummary>[];
  /** Cuántos cumplen la consulta. Falta solo si Azure no permite contarlos. */
  total?: number;
  byState?: Record<string, number>;
  /** Aclaraciones para quien consulta (p. ej., la ruta de área que se usó). */
  note?: string;
}

/** Ejecuta una consulta WIQL y devuelve los primeros `top` con el total real. */
export async function runWiql(env: DevopsEnv, wiql: string, top: number): Promise<WiqlResult> {
  const search = textOperators(wiql);
  let { ids, note, complete } = await wiqlIds(env, search, top);
  const byPrefix = prefixSearch(search);
  if (!ids.length && byPrefix !== search) {
    // Con las palabras completas no hay nada: se prueba una vez por el comienzo de cada una.
    const found = await wiqlIds(env, byPrefix, top).catch(() => null);
    if (found?.ids.length) ({ ids, note, complete } = found);
    // Para un número suelto (un id) no hay otra forma de escribirlo.
    else if (/WORDS\s+'[^']*\p{L}{3}/iu.test(search)) note = [note, WORDS_NOTE].filter(Boolean).join(' ');
  }
  if (!ids.length) return { items: [], total: 0, ...(note ? { note } : {}) };
  const counted = complete && ids.length > top && ids.length <= MAX_COUNTED ? ids.slice(top) : [];
  const [listed, rest] = await Promise.all([
    readFields(env, ids.slice(0, top), WORK_ITEM_FIELDS),
    readFields(env, counted, ['System.Id', 'System.State']),
  ]);
  const items = listed.map(toSummary);
  const allCounted = complete && ids.length <= Math.max(top, MAX_COUNTED);
  return {
    items,
    ...(complete ? { total: ids.length } : {}),
    ...(allCounted ? { byState: countStates([...listed, ...rest]) } : {}),
    ...(note ? { note } : {}),
  };
}

async function wiqlIds(env: DevopsEnv, wiql: string, top: number) {
  let { query, note } = await resolveCurrentIteration(env, pathOperators(wiql));
  for (let attempt = 0; ; attempt++) {
    try {
      return { ids: await queryIds(env, query), note, complete: true };
    } catch (error: unknown) {
      if (!(error instanceof DevopsError) || error.status !== 400) throw error;
      // Más de 20.000 resultados: Azure no los cuenta; se piden solo los primeros.
      if (/VS402337|20000/.test(error.message)) {
        return { ids: await queryIds(env, query, top), note: 'Hay más de 20.000 resultados.', complete: false };
      }
      if (attempt > 0 || !/TF51011/.test(error.message)) throw error;
      const resolved = await resolvePaths(env, query);
      if (resolved.query === query) throw error;
      query = resolved.query;
      note = [note, resolved.note].filter(Boolean).join(' ');
    }
  }
}

async function queryIds(env: DevopsEnv, query: string, top?: number): Promise<number[]> {
  const url = `${orgUrl(env)}/_apis/wit/wiql${top ? `?$top=${top}` : ''}`;
  const result = (await azure(env, url, 'POST', { query })) as { workItems?: { id: number }[] };
  return (result.workItems ?? []).map((w) => w.id);
}

async function readFields(env: DevopsEnv, ids: number[], fields: readonly string[]): Promise<AzureWorkItem[]> {
  const batches: number[][] = [];
  for (let i = 0; i < ids.length; i += BATCH) batches.push(ids.slice(i, i + BATCH));
  const pages = await Promise.all(
    batches.map(
      (batch) =>
        azure(env, `${orgUrl(env)}/_apis/wit/workitems?ids=${batch.join(',')}&fields=${fields.join(',')}`) as Promise<{
          value?: AzureWorkItem[];
        }>,
    ),
  );
  return pages.flatMap((page) => page.value ?? []);
}

function countStates(items: AzureWorkItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const state = String(item.fields?.['System.State'] ?? '') || 'Sin estado';
    counts[state] = (counts[state] ?? 0) + 1;
  }
  return counts;
}

// ─── Áreas y sprints por su nombre corto ────────────────────────────────────

const PATH_FILTER = /(\[System\.(AreaPath|IterationPath)\]\s*(?:=|<>|(?:NOT\s+)?UNDER)\s*)'((?:[^']|'')+)'/gi;

const WORDS_NOTE =
  'Azure busca en los textos por palabras completas y distingue las tildes: prueba con una sola palabra clave o escrita con su tilde.';

/**
 * CONTAINS revisa el texto de todos los work items y en una organización grande no alcanza a responder;
 * CONTAINS WORDS usa el índice y tarda uno o dos segundos.
 */
export function textOperators(wiql: string): string {
  return wiql.replace(
    /(\[System\.(?:Title|Description|History)\]\s+(?:NOT\s+)?)CONTAINS(?!\s+WORDS)(?=\s*')/gi,
    '$1CONTAINS WORDS',
  );
}

/** La misma consulta aceptando palabras que empiecen por el texto buscado (`'mantenim'` → `'mantenim*'`). */
export function prefixSearch(wiql: string): string {
  return wiql.replace(/(?<!NOT\s+)(CONTAINS\s+WORDS\s+'(?:[^']|'')*[\p{L}\p{N}])(?='(?!'))/giu, '$1*');
}

/** Azure no acepta CONTAINS en área ni iteración: equivale a UNDER con el nombre completo. */
export function pathOperators(wiql: string): string {
  return wiql.replace(/(\[System\.(?:AreaPath|IterationPath)\]\s+(?:NOT\s+)?)CONTAINS(\s+WORDS)?(?=\s*')/gi, '$1UNDER');
}

/** Cambia las rutas que no existen ("Sprint 260") por la única ruta completa que termina así. */
async function resolvePaths(env: DevopsEnv, wiql: string): Promise<{ query: string; note: string }> {
  const filters = [...wiql.matchAll(PATH_FILTER)].map((m) => ({
    kind: /area/i.test(m[2]) ? ('areas' as const) : ('iterations' as const),
    path: m[3].replace(/''/g, "'"),
  }));
  const trees = new Map<string, string[]>();
  for (const kind of new Set(filters.map((f) => f.kind))) trees.set(kind, await classificationPaths(env, kind));
  const found = new Map<string, string>();
  for (const { kind, path } of filters) {
    const matches = matchPaths(trees.get(kind) ?? [], path);
    if (matches.length === 1) found.set(`${kind}|${path}`, matches[0]);
    else if (matches.length > 1) {
      throw new DevopsError(
        400,
        `Hay varias rutas para «${path}»: ${matches.slice(0, 8).join(' | ')}. Repite la consulta con la ruta completa.`,
      );
    }
  }
  const used: string[] = [];
  const query = wiql.replace(PATH_FILTER, (whole, start: string, field: string, raw: string) => {
    const path = raw.replace(/''/g, "'");
    const full = found.get(`${/area/i.test(field) ? 'areas' : 'iterations'}|${path}`);
    if (!full || full === path) return whole;
    used.push(`«${path}» = ${full}`);
    return `${start}'${full.replace(/'/g, "''")}'`;
  });
  return { query, note: used.length ? `Ruta usada: ${[...new Set(used)].join('; ')}.` : '' };
}

/** Rutas que son la pedida o terminan en ella (sin distinguir mayúsculas; el proyecto delante es opcional). */
export function matchPaths(paths: readonly string[], wanted: string): string[] {
  const clean = (value: string) =>
    value
      .replace(/^\\+|\\+$/g, '')
      .trim()
      .toLowerCase();
  const target = clean(wanted);
  if (!target) return [];
  const exact = paths.filter((path) => clean(path) === target);
  if (exact.length) return exact.slice(0, 1);
  const endsWith = (path: string, tail: string) => clean(path).endsWith(`\\${tail}`);
  const direct = paths.filter((path) => endsWith(path, target));
  if (direct.length) return direct;
  // "Proyecto\Sprint 260": el modelo se salta los niveles intermedios.
  const [project, ...rest] = target.split('\\');
  const tail = rest.join('\\');
  return tail ? paths.filter((path) => clean(path).startsWith(`${project}\\`) && endsWith(path, tail)) : [];
}

// ─── Sprint actual ──────────────────────────────────────────────────────────

const CURRENT = String.raw`@CurrentIteration(?:\s*\([^)]*\))?(?:\s*([+-])\s*(\d{1,3}))?`;

/** Un sprint con sus fechas (AAAA-MM-DD). */
export interface Sprint {
  path: string;
  start: string;
  finish: string;
}

/**
 * Azure solo entiende `@CurrentIteration` con un equipo, y la app consulta toda la organización:
 * se cambia por los sprints cuyas fechas incluyen hoy (con `± n`, los n siguientes o anteriores).
 */
async function resolveCurrentIteration(env: DevopsEnv, wiql: string): Promise<{ query: string; note: string }> {
  if (!new RegExp(CURRENT, 'i').test(wiql)) return { query: wiql, note: '' };
  const sprints = (await classificationNodes(env, 'iterations')).flatMap((node) =>
    node.leaf && node.start && node.finish ? [{ path: node.path, start: node.start, finish: node.finish }] : [],
  );
  return currentIterationQuery(wiql, sprints, new Date().toISOString().slice(0, 10));
}

/** Cambia cada `@CurrentIteration` de la consulta por las rutas de sus sprints. */
export function currentIterationQuery(
  wiql: string,
  sprints: readonly Sprint[],
  today: string,
): { query: string; note: string } {
  const used = new Set<string>();
  const paths = (sign: string | undefined, amount: string | undefined): string => {
    const offset = Number(amount ?? 0) * (sign === '-' ? -1 : 1);
    const found = sprintsAt(sprints, today, offset);
    if (!found.length) {
      throw new DevopsError(
        400,
        `Ningún sprint de Azure tiene las fechas de @CurrentIteration${offset ? ` ${sign} ${amount}` : ''}. Usa el nombre del sprint (por ejemplo, 'Sprint 260').`,
      );
    }
    found.forEach((s) => used.add(`${s.path} (${s.start} a ${s.finish})`));
    return found.map((s) => `'${s.path.replace(/'/g, "''")}'`).join(', ');
  };
  const query = wiql
    .replace(
      new RegExp(String.raw`(<>|=|NOT\s+UNDER|UNDER)\s*${CURRENT}`, 'gi'),
      (_whole, operator: string, sign?: string, amount?: string) =>
        `${/<>|not/i.test(operator) ? 'NOT IN' : 'IN'} (${paths(sign, amount)})`,
    )
    .replace(new RegExp(CURRENT, 'gi'), (_whole, sign?: string, amount?: string) => paths(sign, amount));
  const next = nextSprints(sprints, today);
  return { query, note: `Sprint usado: ${[...used].join('; ')}.${next ? ` Siguientes: ${next}.` : ''}` };
}

/** Los próximos sprints con sus fechas: con el actual a la mano, suelen preguntar por los que vienen. */
function nextSprints(sprints: readonly Sprint[], today: string): string {
  return [1, 2, 3]
    .flatMap((offset) => sprintsAt(sprints, today, offset))
    .map((s) => `${s.path} (${s.start} a ${s.finish})`)
    .join('; ');
}

/** Los sprints de cada proyecto que incluyen hoy, o los que están `offset` lugares después (o antes). */
function sprintsAt(sprints: readonly Sprint[], today: string, offset: number): Sprint[] {
  const byProject = new Map<string, Sprint[]>();
  for (const sprint of sprints) {
    const project = sprint.path.split('\\')[0];
    byProject.set(project, [...(byProject.get(project) ?? []), sprint]);
  }
  return [...byProject.values()].flatMap((own) => {
    const current = own.filter((s) => s.start <= today && s.finish >= today);
    if (!offset || !current.length) return current;
    const starts = [...new Set(own.map((s) => s.start))].sort();
    const start = starts[starts.indexOf(current[0].start) + offset];
    return own.filter((s) => s.start === start);
  });
}

interface ClassificationNode {
  name: string;
  children?: ClassificationNode[];
  attributes?: { startDate?: string; finishDate?: string };
}

interface PathNode {
  path: string;
  leaf: boolean;
  /** Fechas (AAAA-MM-DD), solo en los sprints que las tienen. */
  start?: string;
  finish?: string;
}

/** Todas las rutas de área o iteración de los proyectos visibles, como las usa WIQL. */
async function classificationPaths(env: DevopsEnv, kind: 'areas' | 'iterations'): Promise<string[]> {
  return (await classificationNodes(env, kind)).map((node) => node.path);
}

async function classificationNodes(env: DevopsEnv, kind: 'areas' | 'iterations'): Promise<PathNode[]> {
  const data = (await azure(env, `${orgUrl(env)}/_apis/projects?$top=50`)) as { value?: { name: string }[] };
  const trees = await Promise.all(
    (data.value ?? [])
      .slice(0, 10)
      .map(
        (project) =>
          azure(
            env,
            `${orgUrl(env)}/${encodeURIComponent(project.name)}/_apis/wit/classificationnodes/${kind}?$depth=10`,
          ).catch(() => null) as Promise<ClassificationNode | null>,
      ),
  );
  const nodes: PathNode[] = [];
  const walk = (node: ClassificationNode, parent: string) => {
    const path = parent ? `${parent}\\${node.name}` : node.name;
    nodes.push({
      path,
      leaf: !node.children?.length,
      start: node.attributes?.startDate?.slice(0, 10),
      finish: node.attributes?.finishDate?.slice(0, 10),
    });
    node.children?.forEach((child) => walk(child, path));
  };
  trees.forEach((tree) => tree && walk(tree, ''));
  return nodes;
}
