import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import { QA_AGENT_BUDGET } from '@core/config/qa-agent-prompts.config';
import type { QaAppPlanDetail, QaAppPlanSummary, QaAppUserStory, QaToolContext } from '../qa-agent.models';
import { localDate } from '../local-date';

/** Dominio `plan` (solo lectura en la Fase 2): planes de prueba guardados en la app. */

const scenariosOf = (plan: QaAppPlanSummary) => plan.userStories.reduce((sum, h) => sum + h.testCases, 0);

export const searchPlans = defineTool({
  name: 'search_plans',
  description:
    'Busca los planes de prueba del usuario en la app por título del plan, id o título de la HU (no mira dentro de los escenarios: para eso, search_scenarios). Sin texto devuelve los más recientes. Devuelve el id del plan, su fecha, sus HU y cuántos escenarios (CP) tiene.',
  kind: 'read',
  domain: 'plan',
  schema: z.object({
    text: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe('Título del plan, id de la HU (ej. 8104789) o parte del título de la HU'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const found = await ctx.plans.searchPlans(args.text ?? '');
    const plans = found.plans.slice(0, QA_AGENT_BUDGET.maxListItems);
    if (!plans.length) return { ok: true, data: 'No hay planes que coincidan.' };
    const rows = plans.map((p) => {
      const hus = p.userStories.map((h) => `${h.customId || '—'} ${h.title} (${h.testCases} CP)`).join('; ');
      return `| ${p.id} | ${p.title} | ${localDate(p.createdAt)} | ${scenariosOf(p)} | ${hus} |`;
    });
    const scenarios = plans.reduce((sum, p) => sum + scenariosOf(p), 0);
    return {
      ok: true,
      data: [
        found.total > plans.length
          ? `Hay ${found.total} planes; aquí van los ${plans.length} más recientes, con ${scenarios} escenarios. Dilo, y para ver otros busca por título o HU.\n`
          : `${plans.length} plan(es) en total, con ${scenarios} escenarios.\n`,
        '| Id del plan | Título | Creado | Escenarios | HU (escenarios) |',
        '|---|---|---|---|---|',
        ...rows,
      ].join('\n'),
    };
  },
});

export const getPlan = defineTool({
  name: 'get_plan',
  description:
    'Lee un plan de prueba de la app por id: sus HU con criterios y escenarios (CP) con precondiciones, pasos y resultado esperado. Usa "hu" para leer solo una HU. Las secciones (estrategia, supuestos, riesgos…) se leen con read_plan_sections.',
  kind: 'read',
  domain: 'plan',
  schema: z.object({
    id: z
      .string()
      .trim()
      .uuid('No es el id de un plan de la app: búscalo primero con search_plans (por HU, título o sprint)')
      .describe('Id (uuid) del plan en la app, lo devuelve search_plans. No es el número de Azure'),
    hu: z.string().trim().max(40).optional().describe('Id visible de la HU para limitar el detalle a ella'),
    with_steps: z.boolean().optional().describe('Incluir los pasos de cada escenario (por defecto sí)'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const plan = await ctx.plans.getPlan(args.id);
    if (!plan) return { ok: false, error: `No existe el plan ${args.id} o no tienes acceso.` };
    return { ok: true, data: describePlan(plan, args.hu, args.with_steps ?? true) };
  },
});

export const searchScenarios = defineTool({
  name: 'search_scenarios',
  description:
    'Busca DENTRO de los escenarios (título, precondiciones, pasos y resultado) de todos los planes del usuario: «¿qué escenario cubre/valida X?», «¿ya tengo un caso de duplicados?». Usa 1 a 3 palabras del negocio, no ids ni números de factura.',
  kind: 'read',
  domain: 'plan',
  schema: z.object({ text: z.string().trim().min(3).max(120).describe('Palabras clave, p. ej. «factura duplicada»') }),
  run: async (args, ctx: QaToolContext) => {
    const found = await ctx.plans.searchScenarios(args.text);
    if (!found.matches.length) {
      return {
        ok: true,
        data: `Ninguno de los ${found.searched} escenarios menciona «${args.text}». Prueba un sinónimo.`,
      };
    }
    const shown = found.total > found.matches.length ? ` (aquí ${found.matches.length})` : '';
    return {
      ok: true,
      data: [
        found.exact
          ? `${found.total} de ${found.searched} escenarios mencionan «${args.text}»${shown}.`
          : `Ningún escenario tiene todas las palabras de «${args.text}»; ${found.total} tienen parte de ellas. Los más cercanos:`,
        '\n| HU | CP | Escenario | Plan | Id del plan |',
        '|---|---|---|---|---|',
        ...found.matches.map(
          (m) => `| ${m.huId || '—'} ${m.huTitle} | CP${m.n} | ${m.title} | ${m.planTitle} | ${m.planId} |`,
        ),
        '\nLee el contenido con read_plan_scenarios antes de afirmar que uno cubre el caso.',
      ].join('\n'),
    };
  },
});

export const PLAN_READ_TOOLS: ToolDefinition<z.ZodType, QaToolContext>[] = [
  searchPlans,
  getPlan,
  searchScenarios,
] as ToolDefinition<z.ZodType, QaToolContext>[];

export function describePlan(plan: QaAppPlanDetail, hu?: string, withSteps = true): string {
  const stories = hu ? plan.userStories.filter((s) => s.customId === hu || s.id === hu) : plan.userStories;
  const header = `# Plan ${plan.title} (id ${plan.id})${plan.cellName ? ` · Célula: ${plan.cellName}` : ''}`;
  if (!stories.length) return `${header}\n\n${hu ? `La HU ${hu} no está en este plan.` : 'El plan no tiene HU.'}`;
  return [header, ...stories.map((s) => describeStory(s, withSteps))].join('\n\n');
}

function describeStory(story: QaAppUserStory, withSteps: boolean): string {
  const cases = story.testCases.map((c, i) => {
    const lines = [`### CP${i + 1}: ${c.title}`];
    if (c.preconditions) lines.push(`Precondiciones: ${c.preconditions}`);
    if (withSteps && c.steps.length) lines.push(...c.steps.map((s, n) => `${n + 1}. ${s}`));
    if (c.expectedResults) lines.push(`Resultado esperado: ${c.expectedResults}`);
    return lines.join('\n');
  });
  return [
    `## HU ${story.customId || story.id}: ${story.title}${story.sprint ? ` (${story.sprint})` : ''}`,
    story.acceptanceCriteria ? `Criterios:\n${story.acceptanceCriteria}` : '',
    cases.length ? cases.join('\n\n') : 'Sin escenarios.',
  ]
    .filter(Boolean)
    .join('\n\n');
}
