import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type { QaToolContext } from '../qa-agent.models';
import { listHeader, numericId, withNote } from './azure.tools';
import { workItemRow } from './card-rows';

/**
 * Dominio `azure`, herramientas generales: leer cualquier API de Azure DevOps de la organización,
 * consultas WIQL libres y comentar un work item. Son abiertas a propósito: el modelo conoce la API
 * REST de Azure DevOps y arma la ruta que necesita; el backend solo permite GET dentro de la
 * organización y bloquea las APIs de credenciales.
 */

const MAX_JSON_CHARS = 14_000;

/** JSON compacto y recortado para el modelo (sin `_links` ni avatares, que solo ocupan espacio). */
export function compactJson(data: unknown, max = MAX_JSON_CHARS): string {
  if (data && typeof data === 'object' && !Object.keys(data).length) return 'Azure respondió sin datos.';
  const text = JSON.stringify(data, (key, value) =>
    key === '_links' || key === 'imageUrl' || key === 'avatar' || key === 'descriptor' ? undefined : value,
  );
  if (text === undefined) return 'Sin datos.';
  return text.length > max
    ? `${text.slice(0, max)}…[recortado: ${text.length} caracteres; pide menos ($top, $select, fields)]`
    : text;
}

/** Valor de una ruta con puntos ("fields.System.Title" también funciona como clave literal). */
function pick(item: unknown, path: string): unknown {
  if (!item || typeof item !== 'object') return undefined;
  const record = item as Record<string, unknown>;
  if (path in record) return record[path];
  const [head, ...rest] = path.split('.');
  return rest.length ? pick(record[head], rest.join('.')) : record[head];
}

const DISABLED_REPO = 'DESHABILITADO en Azure Repos: no se puede leer ni escribir aquí (suele estar en GitHub)';

/** Los campos pedidos. Un repo deshabilitado siempre lo dice: si no, el modelo lo toma por uno activo. */
function pickFields(item: unknown, fields: readonly string[]): Record<string, unknown> {
  const picked = Object.fromEntries(fields.map((f) => [f, pick(item, f)]));
  return pick(item, 'isDisabled') === true ? { ...picked, estado: DISABLED_REPO } : picked;
}

/**
 * Reduce una lista de la API (`value: [...]` o un arreglo): solo los elementos que contienen el
 * texto de `filter` y solo los campos pedidos. Así una lista grande (repos, ramas, builds) cabe.
 */
export function shapeList(data: unknown, fields?: readonly string[], filter?: string): unknown {
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { value?: unknown }).value)
      ? (data as { value: unknown[] }).value
      : null;
  if (!list || (!fields?.length && !filter)) return data;
  const needle = filter?.toLowerCase();
  const items = list
    .filter((item) => !needle || JSON.stringify(item).toLowerCase().includes(needle))
    .map((item) => (fields?.length ? pickFields(item, fields) : item));
  return { count: items.length, total: list.length, value: items };
}

export const azureApiGet = defineTool({
  name: 'azure_api_get',
  description:
    'Lee CUALQUIER dato de Azure DevOps con la API REST (solo lectura, GET): work items con $expand, comentarios, historial (updates), consultas guardadas, iteraciones, áreas, repos, ramas, PRs, commits, archivos, pipelines, builds, logs, test runs, resultados, wikis… Pasa la ruta de la API (p. ej. "Proyecto/_apis/wit/workItems/123/comments" o "Proyecto/_apis/git/repositories/repo/pullrequests?searchCriteria.status=active") o una URL de la API de la organización. Para listas grandes usa fields (campos a devolver de cada elemento, p. ej. ["name","isDisabled","defaultBranch"]) y filter (texto que debe contener el elemento).',
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    route: z
      .string()
      .trim()
      .min(6)
      .max(1000)
      .describe('Ruta de la API con "_apis/" (sin api-version), o URL completa de la organización'),
    fields: z
      .array(z.string().trim().min(1).max(100))
      .max(15)
      .optional()
      .describe('Para listas: campos a devolver de cada elemento (admite rutas con puntos)'),
    filter: z.string().trim().max(100).optional().describe('Para listas: solo elementos que contengan este texto'),
  }),
  run: async (args, ctx: QaToolContext) => ({
    ok: true,
    data: compactJson(shapeList(await ctx.azure.apiGet(args.route), args.fields, args.filter)),
  }),
});

/** Filas mínimas: con menos, el modelo deja por fuera resultados de una lista corta. */
const MIN_ROWS = 20;

export const queryWorkItems = defineTool({
  name: 'query_work_items',
  description:
    "Busca work items con una consulta WIQL libre (solo SELECT): cualquier combinación de campos, fechas, relaciones, tags, áreas, etc. Devuelve el TOTAL real, cuántos hay en cada estado y una tabla (id, tipo, estado, título, asignado, iteración) con los primeros. En [System.AreaPath] e [System.IterationPath] usa UNDER o = con la ruta completa o solo el nombre ('EQU0903 - BRAINSTORM', 'Sprint 260'): se completa sola; @CurrentIteration es el sprint actual y @CurrentIteration - 1 el anterior. Con @CurrentIteration la respuesta trae las fechas del sprint actual y de los tres siguientes: para saberlas basta una consulta con top 1. No admite subconsultas (IN (SELECT…)) ni el tipo de link: lo enlazado a un work item se lee con get_work_item. @Me es el usuario: para lo que tiene a cargo no filtres por estado, salvo que lo pida. Ej.: SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Bug' AND [System.State] <> 'Closed' AND [System.ChangedDate] >= @Today - 7",
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    wiql: z.string().trim().min(10).max(4000).describe('Consulta WIQL que empieza con SELECT'),
    top: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe('Filas de la tabla (20 como mínimo); el total siempre se cuenta completo'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const found = await ctx.azure.queryWorkItems(args.wiql, Math.max(args.top ?? 0, MIN_ROWS));
    if (!found.items.length) return { ok: true, data: withNote('La consulta no devolvió work items (0).', found.note) };
    const rows = found.items.map(
      (w) => `| ${w.id} | ${w.type} | ${w.state} | ${w.title} | ${w.assignedTo || ''} | ${w.iteration || ''} |`,
    );
    return {
      ok: true,
      data: [
        listHeader(found),
        '',
        '| Id | Tipo | Estado | Título | Asignado | Iteración |',
        '|---|---|---|---|---|---|',
        ...rows,
      ].join('\n'),
    };
  },
});

export const addComment = defineTool({
  name: 'add_comment',
  description: 'Agrega un comentario (discusión) a un work item de Azure DevOps (requiere aprobación).',
  kind: 'write',
  domain: 'azure',
  schema: z.object({
    work_item_id: numericId().describe('Id del work item'),
    text: z.string().trim().min(1).max(4000).describe('Texto del comentario'),
  }),
  argLabels: { work_item_id: 'Work item', text: 'Comentario' },
  title: (args) => `Comentar en el work item ${args.work_item_id}`,
  preview: async (args, ctx: QaToolContext) => [(await workItemRow(ctx, args.work_item_id)).row],
  run: async (args, ctx: QaToolContext) => {
    const result = await ctx.azureWrite.updateWorkItemFields({
      workItemId: args.work_item_id,
      fields: { 'System.History': args.text },
    });
    return { ok: true, data: `Comentario agregado al work item ${result.workItemId}.` };
  },
});

function kb(size: number): string {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

export const attachFileToWorkItem = defineTool({
  name: 'attach_file_to_work_item',
  description:
    'Adjunta a un work item de Azure un archivo que el usuario subió en el chat con 📎 (máx. 3 MB), con comentario opcional. Usa el nombre exacto del archivo. Para varias evidencias de un Test Run usa open_evidence_upload. Pide aprobación.',
  kind: 'write',
  domain: 'azure',
  schema: z.object({
    work_item_id: numericId().describe('Id del work item'),
    file_name: z.string().trim().min(1).max(200).describe('Nombre del archivo adjuntado en el chat'),
    comment: z.string().trim().max(1000).optional(),
  }),
  argLabels: { work_item_id: 'Work item', file_name: 'Archivo', comment: 'Comentario' },
  title: (args) => `Adjuntar «${args.file_name}» al work item ${args.work_item_id}`,
  preview: async (args, ctx: QaToolContext) => {
    const file = chatFile(ctx, args.file_name);
    return [
      { label: 'Tamaño', value: `${kb(file.size)} · ${file.type || 'sin tipo'}` },
      (await workItemRow(ctx, args.work_item_id)).row,
    ];
  },
  run: async (args, ctx: QaToolContext) => {
    const file = chatFile(ctx, args.file_name);
    const result = await ctx.azureWrite.attachFile({
      workItemId: args.work_item_id,
      fileName: file.name,
      base64: file.base64,
      comment: args.comment,
    });
    return { ok: true, data: `«${file.name}» adjuntado al work item ${result.workItemId}.` };
  },
});

function chatFile(ctx: QaToolContext, name: string) {
  const files = ctx.files();
  const file = files.find((f) => f.name === name) ?? files.find((f) => f.name.toLowerCase() === name.toLowerCase());
  if (!file) {
    throw new Error(
      files.length
        ? `No hay un archivo «${name}» en el chat. Adjuntos: ${files.map((f) => f.name).join(', ')}.`
        : 'El usuario no ha adjuntado archivos en el chat (botón 📎).',
    );
  }
  return file;
}

export const AZURE_EXPLORE_TOOLS = [
  azureApiGet,
  queryWorkItems,
  addComment,
  attachFileToWorkItem,
] as unknown as ToolDefinition<z.ZodType, QaToolContext>[];
