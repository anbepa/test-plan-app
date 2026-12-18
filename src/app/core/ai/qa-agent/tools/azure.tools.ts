import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import { QA_AGENT_BUDGET } from '../../../config/qa-agent-prompts.config';
import type { QaTestPlanDetail, QaToolContext, QaWorkItemDetail } from '../qa-agent.models';

/** Dominio `azure` (solo lectura en la Fase 2): work items y Test Plans de Azure DevOps. */

/** Id numérico; el modelo a veces lo manda como texto ("8104789"). */
export const numericId = () =>
  z
    .union([
      z.number().int().positive(),
      z
        .string()
        .trim()
        .regex(/^\d{1,10}$/, 'Debe ser un número'),
    ])
    .transform(Number);
const id = numericId();
const shortText = (max: number) => z.string().trim().max(max);
const projectArg = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}_ .\-()]{1,64}$/u, 'Nombre de proyecto no válido')
  .optional()
  .describe('Proyecto de Azure DevOps (solo si la herramienta lo pide)');

export const searchWorkItems = defineTool({
  name: 'search_work_items',
  description:
    'Busca work items de Azure DevOps (HU, bugs, tareas) por texto del título, tipo, estado, iteración o asignado. Devuelve id, tipo, estado y título.',
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    text: shortText(200).optional().describe('Texto que debe contener el título'),
    type: shortText(60).optional().describe('Tipo: "User Story", "Bug", "Task", "Test Plan"…'),
    state: shortText(60).optional().describe('Estado: "Active", "Closed"…'),
    iteration: shortText(200).optional().describe('Ruta o parte de la iteración (sprint)'),
    assigned_to: shortText(120).optional().describe('Nombre o correo de la persona asignada'),
    top: z.number().int().min(1).max(QA_AGENT_BUDGET.maxListItems).optional().describe('Máximo de resultados'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const items = await ctx.azure.searchWorkItems({
      text: args.text,
      type: args.type,
      state: args.state,
      iteration: args.iteration,
      assignedTo: args.assigned_to,
      top: args.top ?? 15,
    });
    if (!items.length) return { ok: true, data: 'Sin resultados para esos filtros.' };
    const rows = items.map((w) => `| ${w.id} | ${w.type} | ${w.state} | ${w.title} | ${w.assignedTo || ''} |`);
    return {
      ok: true,
      data: ['| Id | Tipo | Estado | Título | Asignado |', '|---|---|---|---|---|', ...rows].join('\n'),
    };
  },
});

export const getWorkItem = defineTool({
  name: 'get_work_item',
  description:
    'Lee un work item de Azure DevOps por id: título, tipo, estado, descripción, criterios de aceptación y relaciones (links, adjuntos, work items relacionados).',
  kind: 'read',
  domain: 'azure',
  schema: z.object({ id: id.describe('Id numérico del work item') }),
  run: async (args, ctx: QaToolContext) => ({ ok: true, data: describeWorkItem(await ctx.azure.getWorkItem(args.id)) }),
});

export const searchTestPlans = defineTool({
  name: 'search_test_plans',
  description:
    'Busca Test Plans del módulo Test Plans de Azure DevOps por nombre. Devuelve id, nombre, estado e iteración.',
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    name: shortText(200).optional().describe('Texto que debe contener el nombre del plan (ej. un id de HU)'),
    project: projectArg,
    top: z.number().int().min(1).max(QA_AGENT_BUDGET.maxListItems).optional().describe('Máximo de resultados'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const plans = await ctx.azure.searchTestPlans({ name: args.name, top: args.top ?? 15, project: args.project });
    if (!plans.length) return { ok: true, data: 'No hay Test Plans que coincidan.' };
    const rows = plans.map((p) => `| ${p.id} | ${p.name} | ${p.state || ''} | ${p.iteration || ''} |`);
    return { ok: true, data: ['| Id | Nombre | Estado | Iteración |', '|---|---|---|---|', ...rows].join('\n') };
  },
});

export const getTestPlan = defineTool({
  name: 'get_test_plan',
  description: 'Lee un Test Plan de Azure DevOps con sus suites y, si se pide, los casos de prueba de cada suite.',
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    id: id.describe('Id numérico del Test Plan'),
    include_cases: z.boolean().optional().describe('Incluir los casos de cada suite (por defecto sí)'),
    project: projectArg,
  }),
  run: async (args, ctx: QaToolContext) => ({
    ok: true,
    data: describeTestPlan(
      await ctx.azure.getTestPlan(args.id, { includeCases: args.include_cases ?? true, project: args.project }),
    ),
  }),
});

export const AZURE_READ_TOOLS: ToolDefinition<z.ZodType, QaToolContext>[] = [
  searchWorkItems,
  getWorkItem,
  searchTestPlans,
  getTestPlan,
] as ToolDefinition<z.ZodType, QaToolContext>[];

export function describeWorkItem(w: QaWorkItemDetail): string {
  const relations = w.relations.map((r) => `- ${r.rel}: ${r.name ? `${r.name} — ` : ''}${r.url}`);
  return [
    `# ${w.type} ${w.id}: ${w.title}`,
    `Estado: ${w.state}${w.assignedTo ? ` · Asignado: ${w.assignedTo}` : ''}${w.iteration ? ` · Iteración: ${w.iteration}` : ''}`,
    w.areaPath ? `Área: ${w.areaPath}` : '',
    w.description ? `\n## Descripción\n${w.description}` : '',
    w.acceptanceCriteria ? `\n## Criterios de aceptación\n${w.acceptanceCriteria}` : '',
    relations.length ? `\n## Relaciones\n${relations.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function describeTestPlan(plan: QaTestPlanDetail): string {
  const suites = plan.suites.map((s) => {
    const cases = s.testCases.map((c) => `  - ${c.id}: ${c.title}`);
    return [`- Suite ${s.id}: ${s.name} (${s.testCases.length} caso(s))`, ...cases].join('\n');
  });
  return [
    `# Test Plan ${plan.id}: ${plan.name}`,
    [plan.state, plan.iteration, plan.owner].filter(Boolean).join(' · '),
    suites.length ? `\n## Suites\n${suites.join('\n')}` : '\nSin suites.',
  ]
    .filter(Boolean)
    .join('\n');
}
