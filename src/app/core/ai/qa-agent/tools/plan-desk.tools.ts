import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type { QaPlanSections, QaRiskInput, QaToolContext } from '../qa-agent.models';
import { planRow } from './card-rows';

/**
 * Dominio `plan`, resto del plan: secciones (alcance, estrategia, supuestos…), estrategia de riesgos
 * y exportar los escenarios. Guardar secciones y riesgos pide aprobación; la tarjeta muestra el
 * antes → después calculado sin guardar.
 */

const planId = z.string().trim().min(1).max(64).describe('Id del plan de la app (uuid de search_plans/get_plan)');
const section = z.string().trim().max(8000);

export const updatePlanSections = defineTool({
  name: 'update_plan_sections',
  description:
    'Cambia secciones del plan de la app: título, célula, link del repositorio, fuera de alcance, estrategia, limitaciones, supuestos y equipo. Pasa solo las secciones que cambian, con el texto completo nuevo. Pide aprobación.',
  kind: 'write',
  domain: 'plan',
  schema: z.object({
    plan_id: planId,
    title: z.string().trim().min(1).max(300).optional(),
    cell_name: z.string().trim().max(200).optional(),
    repository_link: z.string().trim().max(1000).optional(),
    out_of_scope: section.optional().describe('Fuera de alcance'),
    strategy: section.optional().describe('Estrategia de pruebas'),
    limitations: section.optional().describe('Limitaciones'),
    assumptions: section.optional().describe('Supuestos'),
    team: section.optional().describe('Equipo de trabajo'),
  }),
  argLabels: {
    plan_id: 'Plan',
    title: 'Título',
    cell_name: 'Célula',
    repository_link: 'Repositorio',
    out_of_scope: 'Fuera de alcance',
    strategy: 'Estrategia',
    limitations: 'Limitaciones',
    assumptions: 'Supuestos',
    team: 'Equipo',
  },
  hiddenArgs: ['plan_id'],
  title: () => 'Actualizar secciones del plan',
  preview: async ({ plan_id, ...changes }, ctx: QaToolContext) => [
    await planRow(ctx, plan_id),
    {
      label: 'Cambios',
      value: (await ctx.planDesk.updateSections(plan_id, changes as QaPlanSections, true)).join('\n'),
    },
  ],
  run: async ({ plan_id, ...changes }, ctx: QaToolContext) => {
    const lines = await ctx.planDesk.updateSections(plan_id, changes as QaPlanSections);
    return { ok: true, data: `Plan actualizado.\n${lines.join('\n')}` };
  },
});

/** Lo que se envía de cada sección: el equipo o la estrategia pueden ser muy largos. */
const MAX_SECTION_CHARS = 3_000;

export const readPlanSections = defineTool({
  name: 'read_plan_sections',
  description:
    'Lee las secciones del plan de la app: título, célula, link del repositorio, fuera de alcance, estrategia, limitaciones, supuestos, equipo y estrategia de riesgos.',
  kind: 'read',
  domain: 'plan',
  schema: z.object({ plan_id: planId }),
  run: async (args, ctx: QaToolContext) => ({
    ok: true,
    data: (await ctx.planDesk.readSections(args.plan_id))
      .map(({ label, text }) => {
        const shown = text.length > MAX_SECTION_CHARS ? `${text.slice(0, MAX_SECTION_CHARS)}…[recortado]` : text;
        return `## ${label}\n${shown || '(vacío)'}`;
      })
      .join('\n\n'),
  }),
});

const scenarioList = z.array(z.string().trim().min(1).max(500)).max(20);

export const updateRiskStrategy = defineTool({
  name: 'update_risk_strategy',
  description:
    'Llena o cambia la estrategia de riesgos del plan (la que luego se sube a Azure como matriz de riesgos): probabilidad de, puede ocurrir, lo que podría ocasionar, impacto (1-5), probabilidad (25, 50, 75 o 100 %) y escenarios positivos/alternos. Pasa solo lo que cambia: se combina con lo guardado. Pide aprobación.',
  kind: 'write',
  domain: 'plan',
  schema: z.object({
    plan_id: planId,
    probabilidad_de: z.string().trim().max(1000).optional(),
    puede_ocurrir: z.string().trim().max(1000).optional(),
    lo_que_podria_ocasionar: z.string().trim().max(1000).optional(),
    impacto: z.number().int().min(1).max(5).optional().describe('1 ninguno, 2 bajo, 3 moderado, 4 alto, 5 crítico'),
    probabilidad: z
      .union([z.literal(25), z.literal(50), z.literal(75), z.literal(100)], {
        error: 'Usa 25, 50, 75 o 100 (100 = ya ocurrió)',
      })
      .optional()
      .describe('25 poca, 50 puede ocurrir, 75 gran posibilidad, 100 ya ocurrió'),
    escenarios_positivos: scenarioList.optional(),
    escenarios_alternos: scenarioList.optional(),
  }),
  argLabels: {
    plan_id: 'Plan',
    probabilidad_de: 'Probabilidad de',
    puede_ocurrir: 'Puede ocurrir',
    lo_que_podria_ocasionar: 'Lo que podría ocasionar',
    impacto: 'Impacto',
    probabilidad: 'Probabilidad',
    escenarios_positivos: 'Escenarios positivos',
    escenarios_alternos: 'Escenarios alternos',
  },
  hiddenArgs: ['plan_id'],
  title: () => 'Actualizar la estrategia de riesgos del plan',
  preview: async ({ plan_id, ...risk }, ctx: QaToolContext) => {
    const result = await ctx.planDesk.updateRisk(plan_id, risk as QaRiskInput, true);
    return [
      await planRow(ctx, plan_id),
      { label: 'Resultado', value: result.summary },
      ...(result.missing.length ? [{ label: 'Falta', value: result.missing.join(', ') }] : []),
    ];
  },
  run: async ({ plan_id, ...risk }, ctx: QaToolContext) => {
    const result = await ctx.planDesk.updateRisk(plan_id, risk as QaRiskInput);
    const missing = result.missing.length ? `\nAún falta: ${result.missing.join(', ')}.` : '\nEstá completa.';
    return { ok: true, data: `Estrategia de riesgos guardada.\n${result.summary}${missing}` };
  },
});

export const exportScenarios = defineTool({
  name: 'export_scenarios',
  description:
    'Descarga en el navegador del usuario los escenarios de una HU del plan en Word (docx), PDF o CSV. Si pide Excel, descarga el CSV sin preguntar (se abre en Excel) y dilo.',
  kind: 'read',
  domain: 'plan',
  schema: z.object({
    plan_id: planId,
    hu_id: z.string().trim().min(1).max(64).describe('Id de la HU en el plan'),
    format: z.enum(['docx', 'pdf', 'csv']),
  }),
  run: async (args, ctx: QaToolContext) => ({
    ok: true,
    data: await ctx.planDesk.exportScenarios(args.plan_id, args.hu_id, args.format),
  }),
});

export const PLAN_DESK_TOOLS = [
  readPlanSections,
  updatePlanSections,
  updateRiskStrategy,
  exportScenarios,
] as unknown as ToolDefinition<z.ZodType, QaToolContext>[];
