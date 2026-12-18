import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type { QaToolContext } from '../qa-agent.models';
import { numericId } from './azure.tools';

/**
 * Dominio `azure`, herramientas generales: leer cualquier API de Azure DevOps de la organización,
 * consultas WIQL libres y comentar un work item. Son abiertas a propósito: el modelo conoce la API
 * REST de Azure DevOps y arma la ruta que necesita; el backend solo permite GET dentro de la
 * organización y bloquea las APIs de credenciales.
 */

const MAX_JSON_CHARS = 14_000;

/** JSON compacto y recortado para el modelo (sin `_links` ni avatares, que solo ocupan espacio). */
export function compactJson(data: unknown, max = MAX_JSON_CHARS): string {
  const text = JSON.stringify(data, (key, value) =>
    key === '_links' || key === 'imageUrl' || key === 'avatar' || key === 'descriptor' ? undefined : value,
  );
  if (text === undefined) return 'Sin datos.';
  return text.length > max
    ? `${text.slice(0, max)}…[recortado: ${text.length} caracteres; pide menos ($top, $select, fields)]`
    : text;
}

export const azureApiGet = defineTool({
  name: 'azure_api_get',
  description:
    'Lee CUALQUIER dato de Azure DevOps con la API REST (solo lectura, GET): work items con $expand, comentarios, historial (updates), consultas guardadas, iteraciones, áreas, repos, ramas, PRs, commits, archivos, pipelines, builds, logs, test runs, resultados, wikis… Pasa la ruta de la API (p. ej. "Proyecto/_apis/wit/workItems/123/comments" o "Proyecto/_apis/git/repositories/repo/pullrequests?searchCriteria.status=active") o una URL de la API de la organización. Usa $top/$select para no traer de más.',
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    route: z
      .string()
      .trim()
      .min(6)
      .max(1000)
      .describe('Ruta de la API con "_apis/" (sin api-version), o URL completa de la organización'),
  }),
  run: async (args, ctx: QaToolContext) => ({ ok: true, data: compactJson(await ctx.azure.apiGet(args.route)) }),
});

export const queryWorkItems = defineTool({
  name: 'query_work_items',
  description:
    "Busca work items con una consulta WIQL libre (solo SELECT): cualquier combinación de campos, fechas, relaciones, tags, áreas, etc. Devuelve id, tipo, estado, título, asignado e iteración. Ej.: SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Bug' AND [System.State] <> 'Closed' AND [System.ChangedDate] >= @Today - 7",
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    wiql: z.string().trim().min(10).max(4000).describe('Consulta WIQL que empieza con SELECT'),
    top: z.number().int().min(1).max(25).optional().describe('Máximo de resultados (20 por defecto)'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const items = await ctx.azure.queryWorkItems(args.wiql, args.top);
    if (!items.length) return { ok: true, data: 'La consulta no devolvió work items.' };
    const rows = items.map(
      (w) => `| ${w.id} | ${w.type} | ${w.state} | ${w.title} | ${w.assignedTo || ''} | ${w.iteration || ''} |`,
    );
    return {
      ok: true,
      data: ['| Id | Tipo | Estado | Título | Asignado | Iteración |', '|---|---|---|---|---|---|', ...rows].join('\n'),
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
  run: async (args, ctx: QaToolContext) => {
    const result = await ctx.azureWrite.updateWorkItemFields({
      workItemId: args.work_item_id,
      fields: { 'System.History': args.text },
    });
    return { ok: true, data: `Comentario agregado al work item ${result.workItemId}.` };
  },
});

export const AZURE_EXPLORE_TOOLS = [azureApiGet, queryWorkItems, addComment] as unknown as ToolDefinition<
  z.ZodType,
  QaToolContext
>[];
