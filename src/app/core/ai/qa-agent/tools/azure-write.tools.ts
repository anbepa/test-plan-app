import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type { QaToolContext, QaWorkItemDetail } from '../qa-agent.models';
import { numericId } from './azure.tools';
import { planRow, workItemRow } from './card-rows';

/**
 * Dominio `azure`, escrituras (Fase 3). Todas son `write`: el grafo solo las ejecuta con la
 * aprobación del usuario para esos argumentos exactos (ver agent-kit/approval.ts).
 */

const id = numericId();
const text = (max: number) => z.string().trim().min(1).max(max);
const project = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}_ .\-()]{1,64}$/u, 'Nombre de proyecto no válido')
  .optional()
  .describe('Proyecto de Azure DevOps (solo si hace falta)');

export const createTestPlan = defineTool({
  name: 'create_test_plan',
  description:
    'Crea un Test Plan en el módulo Test Plans de Azure DevOps (requiere aprobación del usuario). Devuelve su id y la suite raíz.',
  kind: 'write',
  domain: 'azure',
  argLabels: { name: 'Nombre', area_path: 'Área', iteration: 'Iteración', project: 'Proyecto' },
  title: (args) => `Crear el Test Plan «${args.name}» en Azure DevOps`,
  schema: z.object({
    name: text(256).describe('Nombre del plan (incluye el id de la HU si aplica)'),
    area_path: z.string().trim().max(256).optional().describe('Ruta de área'),
    iteration: z.string().trim().max(256).optional().describe('Ruta de iteración (sprint)'),
    project,
  }),
  run: async (args, ctx: QaToolContext) => {
    const plan = await ctx.azureWrite.createTestPlan({
      name: args.name,
      areaPath: args.area_path,
      iteration: args.iteration,
      project: args.project,
    });
    return {
      ok: true,
      data: `Test Plan creado: ${plan.id} «${plan.name}»${plan.rootSuiteId ? ` (suite raíz ${plan.rootSuiteId})` : ''}${plan.url ? ` · ${plan.url}` : ''}.`,
    };
  },
});

export const createTestSuite = defineTool({
  name: 'create_test_suite',
  description: 'Crea una suite estática dentro de un Test Plan de Azure DevOps (requiere aprobación).',
  kind: 'write',
  domain: 'azure',
  argLabels: { plan_id: 'Test Plan', name: 'Nombre de la suite', parent_suite_id: 'Suite padre', project: 'Proyecto' },
  title: (args) => `Crear la suite «${args.name}» en el Test Plan ${args.plan_id}`,
  schema: z.object({
    plan_id: id.describe('Id del Test Plan'),
    name: text(256).describe('Nombre de la suite'),
    parent_suite_id: id.optional().describe('Suite padre (por defecto, la raíz del plan)'),
    project,
  }),
  run: async (args, ctx: QaToolContext) => {
    const suite = await ctx.azureWrite.createTestSuite({
      planId: args.plan_id,
      name: args.name,
      parentSuiteId: args.parent_suite_id,
      project: args.project,
    });
    return { ok: true, data: `Suite creada: ${suite.id} «${suite.name}» en el Test Plan ${args.plan_id}.` };
  },
});

export const addLinkToWorkItem = defineTool({
  name: 'add_link_to_work_item',
  description:
    'Agrega un link (Hyperlink, como "Add link" en Azure) a un work item: por ejemplo, el enlace del plan de pruebas a la HU (requiere aprobación).',
  kind: 'write',
  domain: 'azure',
  argLabels: { work_item_id: 'Work item', url: 'Enlace', comment: 'Comentario' },
  title: (args) => `Agregar un link al work item ${args.work_item_id}`,
  preview: async (args, ctx: QaToolContext) => [(await workItemRow(ctx, args.work_item_id)).row],
  schema: z.object({
    work_item_id: id.describe('Id del work item que recibe el link'),
    url: z
      .string()
      .trim()
      .max(2048)
      .url('Debe ser una URL')
      .regex(/^https:\/\//i, 'Solo enlaces https')
      .describe('URL del enlace (https)'),
    comment: z.string().trim().max(500).optional().describe('Comentario del link'),
  }),
  run: async (args, ctx: QaToolContext) => {
    await ctx.azureWrite.addWorkItemLink({ workItemId: args.work_item_id, url: args.url, comment: args.comment });
    return { ok: true, data: `Link agregado al work item ${args.work_item_id}.` };
  },
});

const FIELD_NAME: Record<string, string> = {
  title: 'Título',
  state: 'Estado',
  tags: 'Etiquetas',
  assigned_to: 'Asignado a',
  iteration: 'Iteración',
  priority: 'Prioridad',
};

/** Campos que el agente puede cambiar (argumento → campo de Azure). */
export const EDITABLE_FIELDS: Record<string, string> = {
  title: 'System.Title',
  state: 'System.State',
  tags: 'System.Tags',
  assigned_to: 'System.AssignedTo',
  iteration: 'System.IterationPath',
  priority: 'Microsoft.VSTS.Common.Priority',
  comment: 'System.History',
};

/** Valor actual de cada campo, para que la tarjeta muestre el antes → después. */
const CURRENT_VALUE: Record<string, (w: QaWorkItemDetail) => string | undefined> = {
  title: (w) => w.title,
  state: (w) => w.state,
  tags: (w) => w.tags,
  assigned_to: (w) => w.assignedTo,
  iteration: (w) => w.iteration,
  priority: (w) => w.priority,
};

export const updateWorkItemFields = defineTool({
  name: 'update_work_item_fields',
  description:
    'Cambia campos de un work item de Azure DevOps: título, estado, etiquetas, prioridad, asignado, iteración o agrega un comentario (requiere aprobación). Es lo único que puede cambiar: si piden otro campo, dilo sin buscar otra forma.',
  kind: 'write',
  domain: 'azure',
  argLabels: {
    work_item_id: 'Work item',
    title: 'Título',
    state: 'Estado',
    tags: 'Etiquetas',
    assigned_to: 'Asignado a',
    iteration: 'Iteración',
    priority: 'Prioridad',
    comment: 'Comentario',
  },
  title: (args) => `Actualizar el work item ${args.work_item_id}`,
  preview: async (args, ctx: QaToolContext) => {
    const { row, item } = await workItemRow(ctx, args.work_item_id);
    const changes = Object.entries(CURRENT_VALUE)
      .filter(([key]) => args[key as keyof typeof args] !== undefined)
      .map(([key, read]) => `${FIELD_NAME[key]}: ${read(item!) || '(vacío)'} → ${args[key as keyof typeof args]}`);
    return [row, ...(item && changes.length ? [{ label: 'Cambios', value: changes.join('\n') }] : [])];
  },
  schema: z
    .object({
      work_item_id: id.describe('Id del work item'),
      title: z.string().trim().min(1).max(255).optional().describe('Nuevo título'),
      state: z.string().trim().min(1).max(60).optional().describe('Nuevo estado'),
      tags: z
        .string()
        .trim()
        .max(400)
        .optional()
        .describe(
          'Lista completa de etiquetas separadas por ";": reemplaza las actuales, así que incluye las que ya tiene',
        ),
      assigned_to: z.string().trim().max(120).optional().describe('Correo o nombre de la persona'),
      iteration: z.string().trim().max(256).optional().describe('Ruta de iteración'),
      priority: z
        .union([z.string().trim(), z.number()])
        .transform(String)
        .refine((v) => /^[1-4]$/.test(v), 'Usa 1, 2, 3 o 4')
        .optional()
        .describe('Prioridad: 1 (más alta) a 4'),
      comment: z.string().trim().min(1).max(4000).optional().describe('Comentario para la discusión'),
    })
    .refine((v) => Object.keys(EDITABLE_FIELDS).some((key) => v[key as keyof typeof v] !== undefined), {
      message: 'Indica al menos un campo a cambiar',
    }),
  run: async (args, ctx: QaToolContext) => {
    const fields: Record<string, string> = {};
    for (const [key, field] of Object.entries(EDITABLE_FIELDS)) {
      const value = args[key as keyof typeof args];
      if (typeof value === 'string') fields[field] = value;
    }
    const result = await ctx.azureWrite.updateWorkItemFields({ workItemId: args.work_item_id, fields });
    return { ok: true, data: `Work item ${result.workItemId} actualizado (${result.updated.join(', ')}).` };
  },
});

export const uploadRiskMatrix = defineTool({
  name: 'upload_risk_matrix',
  description:
    'Sube a la Matriz de Riesgos de un plan de Azure (work item del plan) el riesgo guardado en la estrategia de riesgos de un plan de la app. No duplica si ya existe (requiere aprobación). Mira antes esa sección con read_plan_sections: si está (vacío) no hay nada que subir, así que dilo y ofrece llenarla sin buscar el plan de Azure.',
  kind: 'write',
  domain: 'azure',
  argLabels: { azure_plan_id: 'Plan en Azure (work item)', app_plan_id: 'Plan de la app' },
  hiddenArgs: ['app_plan_id'],
  title: (args) => `Subir la matriz de riesgos al plan ${args.azure_plan_id} de Azure`,
  preview: async (args, ctx: QaToolContext) => {
    const risk = (await ctx.planDesk.readSections(args.app_plan_id)).find((s) => /riesgo/i.test(s.label));
    if (!risk?.text.trim()) {
      throw new Error('El plan de la app no tiene estrategia de riesgos: llénala antes con update_risk_strategy');
    }
    return [
      await planRow(ctx, args.app_plan_id),
      (await workItemRow(ctx, args.azure_plan_id)).row,
      { label: 'Riesgo que se sube', value: risk.text.slice(0, 1500) },
    ];
  },
  schema: z.object({
    azure_plan_id: id.describe('Id del work item del plan de pruebas en Azure'),
    app_plan_id: z.string().trim().uuid('Id de plan de la app no válido').describe('Id (uuid) del plan en la app'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const result = await ctx.azureWrite.uploadRiskMatrix({
      azurePlanId: args.azure_plan_id,
      appPlanId: args.app_plan_id,
    });
    return {
      ok: true,
      data: result.created
        ? `Riesgo creado en la matriz del plan ${args.azure_plan_id}.`
        : `El riesgo ya existía en el plan ${args.azure_plan_id}: no se duplicó.`,
    };
  },
});

export const AZURE_WRITE_TOOLS: ToolDefinition<z.ZodType, QaToolContext>[] = [
  createTestPlan,
  createTestSuite,
  addLinkToWorkItem,
  updateWorkItemFields,
  uploadRiskMatrix,
] as ToolDefinition<z.ZodType, QaToolContext>[];
