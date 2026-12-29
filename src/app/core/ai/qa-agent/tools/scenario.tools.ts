import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import { describeScenarios, type ScenarioEditResult, type ScenarioOp } from '../../hu-scenario-ops';
import type { QaScenarioDraft, QaToolContext } from '../qa-agent.models';
import { planRow } from './card-rows';

/**
 * Dominio `plan`: generar escenarios de una HU (igual que "Generar planes de prueba"), revisarlos y
 * guardarlos en un plan, y hacer CRUD sobre los escenarios de una HU ya guardada. Guardar, editar y
 * quitar una HU piden aprobación; la tarjeta muestra los escenarios o los cambios.
 */

const huId = z.coerce.number().int().positive().max(9_999_999_999);
const planId = z.string().trim().min(1).max(64).describe('Id del plan de la app (uuid de search_plans/get_plan)');
const appHuId = z.string().trim().min(1).max(64).describe('Id de la HU en el plan (número de Azure o id de la app)');
const text = z.string().trim().max(4000);

const scenarioOp = z
  .object({
    op: z.enum(['add_case', 'update_case', 'delete_case', 'add_step', 'update_step', 'delete_step', 'append_text']),
    case: z.number().int().positive().optional().describe('Número de escenario (CPn)'),
    step: z.number().int().positive().optional().describe('Número de paso'),
    after_step: z.number().int().min(0).optional(),
    position: z.number().int().positive().optional(),
    title: text.optional(),
    preconditions: text.optional(),
    expected_results: text.optional(),
    steps: z.array(text).max(40).optional(),
    text: text.optional(),
    field: z.enum(['title', 'preconditions', 'expected_results', 'step']).optional(),
  })
  .describe('Una operación sobre la matriz');
const ops = z.array(scenarioOp).min(1).max(30).describe('Cambios a aplicar, en orden');

export function draftSummary(draft: QaScenarioDraft, maxChars = 9_000): string {
  const gap = draft.coverageGap.length
    ? `\nCriterios sin escenario: ${draft.coverageGap.join('; ')}`
    : '\nTodos los criterios quedaron cubiertos.';
  return [
    `Borrador ${draft.id} · HU ${draft.huId} «${draft.huTitle}» · contexto: ${draft.context === 'code' ? 'criterios + código' : 'solo criterios'}${gap}`,
    describeScenarios(draft.cases, undefined, maxChars),
  ].join('\n');
}

/** Lista corta de escenarios (para la tarjeta de aprobación). */
function caseList(cases: { title: string; steps?: unknown[] }[]): string {
  return cases.map((tc, i) => `CP${i + 1}. ${tc.title} (${tc.steps?.length ?? 0} pasos)`).join('\n');
}

function changesText(result: ScenarioEditResult): string {
  if (result.errors.length) throw new Error(result.errors.join(' '));
  return result.changes
    .map((c) => {
      const sign = c.kind === 'add' ? '+' : c.kind === 'delete' ? '−' : '~';
      const texts = [c.before, c.after].filter((value) => value !== undefined).map((value) => `«${short(value)}»`);
      return `${sign} ${c.target}: ${c.detail}${texts.length ? ` ${texts.join(' → ')}` : ''}`;
    })
    .join('\n');
}

/** Quien aprueba debe ver el texto que cambia, no solo que cambia. */
function short(value: string | undefined): string {
  const flat = (value || 'vacío').replace(/\s*\n\s*/g, ' / ');
  return flat.length > 300 ? `${flat.slice(0, 300)}…` : flat;
}

export const generateScenarios = defineTool({
  name: 'generate_scenarios',
  description:
    'Genera los escenarios de prueba de una HU de Azure con el mismo flujo que la app (interpreta los criterios y, con contexto "code", revisa el código de los PRs/commits de la HU). Tarda 1 minuto (criterios) o 3-6 (código). Devuelve un borrador (draft_id) que NO está guardado: muéstraselo al usuario y guárdalo con save_test_plan.',
  kind: 'read',
  domain: 'plan',
  longRunning: true,
  schema: z.object({
    hu_id: huId.describe('Id de la HU en Azure DevOps'),
    context: z
      .enum(['criteria', 'code'])
      .describe('"criteria": solo criterios de aceptación. "code": criterios + código de la HU (como en manual).'),
    instructions: z.string().trim().max(1000).optional().describe('Indicaciones extra del usuario'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const draft = await ctx.scenarios.generate(
      { huId: args.hu_id, context: args.context, instructions: args.instructions },
      (message) => ctx.progress?.(message),
    );
    return { ok: true, data: draftSummary(draft) };
  },
});

export const editDraftScenarios = defineTool({
  name: 'edit_draft_scenarios',
  description:
    'Cambia un borrador de escenarios (agregar, editar o quitar escenarios y pasos) antes de guardarlo. No guarda nada.',
  kind: 'read',
  domain: 'plan',
  schema: z.object({ draft_id: z.string().trim().min(1).max(40), ops }),
  run: async (args, ctx: QaToolContext) => {
    const result = ctx.scenarios.editDraft(args.draft_id, args.ops as ScenarioOp[]);
    if (result.errors.length) return { ok: false, error: result.errors.join(' ') };
    const draft = ctx.scenarios.draft(args.draft_id)!;
    return { ok: true, data: `${changesText(result)}\n\n${draftSummary(draft)}` };
  },
});

export const saveTestPlan = defineTool({
  name: 'save_test_plan',
  description:
    'Guarda uno o más borradores de escenarios en "Planes de prueba" de la app: crea un plan nuevo o, con plan_id, agrega las HU a un plan existente. Pide aprobación.',
  kind: 'write',
  domain: 'plan',
  schema: z.object({
    draft_ids: z.array(z.string().trim().min(1).max(40)).min(1).max(10).describe('Borradores a guardar'),
    plan_id: planId.optional().describe('Plan existente al que se agregan las HU (vacío = plan nuevo)'),
    title: z.string().trim().max(300).optional().describe('Nombre del plan nuevo (vacío = plantilla de la app)'),
  }),
  argLabels: { draft_ids: 'Borradores', plan_id: 'Plan existente', title: 'Nombre del plan' },
  hiddenArgs: ['draft_ids', 'plan_id'],
  title: (args) => (args.plan_id ? 'Agregar HU al plan de pruebas' : 'Crear plan de pruebas'),
  preview: async (args, ctx: QaToolContext) => [
    ...(args.plan_id ? [await planRow(ctx, args.plan_id)] : []),
    ...args.draft_ids.map((id) => {
      const draft = ctx.scenarios.draft(id);
      if (!draft) throw new Error(`No existe el borrador ${id}: genera de nuevo los escenarios`);
      return { label: `HU ${draft.huId} · ${draft.cases.length} escenarios`, value: caseList(draft.cases) };
    }),
  ],
  run: async (args, ctx: QaToolContext) => {
    const saved = await ctx.scenarios.saveToPlan({ draftIds: args.draft_ids, planId: args.plan_id, title: args.title });
    return {
      ok: true,
      data: `${saved.created ? 'Plan creado' : 'Plan actualizado'}: «${saved.title}» (id ${saved.planId}) con HU ${saved.userStories.join(', ')}. Se ve en "Planes de prueba".`,
    };
  },
});

export const readPlanScenarios = defineTool({
  name: 'read_plan_scenarios',
  description: 'Lee los escenarios completos (precondiciones, pasos, resultado) de una HU guardada en un plan.',
  kind: 'read',
  domain: 'plan',
  schema: z.object({
    plan_id: planId,
    hu_id: appHuId,
    cases: z.array(z.number().int().positive()).max(40).optional().describe('Solo estos CP'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const { huTitle, cases } = await ctx.scenarios.planScenarios(args.plan_id, args.hu_id);
    return { ok: true, data: `HU ${args.hu_id} «${huTitle}»\n${describeScenarios(cases, args.cases)}` };
  },
});

export const editPlanScenarios = defineTool({
  name: 'edit_plan_scenarios',
  description:
    'Agrega, edita o elimina escenarios y pasos de una HU guardada en un plan. Lee antes con read_plan_scenarios. Pide aprobación.',
  kind: 'write',
  domain: 'plan',
  schema: z.object({ plan_id: planId, hu_id: appHuId, ops }),
  argLabels: { plan_id: 'Plan', hu_id: 'HU', ops: 'Operaciones' },
  hiddenArgs: ['ops', 'plan_id'],
  // Borrar un escenario no se puede deshacer: pide la segunda confirmación.
  isDanger: (args) => args.ops.some((op) => op.op === 'delete_case'),
  title: (args) => `Editar escenarios de la HU ${args.hu_id}`,
  preview: async (args, ctx: QaToolContext) => [
    await planRow(ctx, args.plan_id),
    {
      label: 'Cambios',
      value: changesText(
        await ctx.scenarios.editPlanScenarios(args.plan_id, args.hu_id, args.ops as ScenarioOp[], true),
      ),
    },
  ],
  run: async (args, ctx: QaToolContext) => {
    const result = await ctx.scenarios.editPlanScenarios(args.plan_id, args.hu_id, args.ops as ScenarioOp[]);
    return { ok: true, data: `Guardado.\n${changesText(result)}` };
  },
});

export const removeUserStoryFromPlan = defineTool({
  name: 'remove_user_story_from_plan',
  description:
    'Quita una HU (con todos sus escenarios) de un plan de la app. Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: 'plan',
  schema: z.object({ plan_id: planId, hu_id: appHuId }),
  argLabels: { plan_id: 'Plan', hu_id: 'HU' },
  hiddenArgs: ['plan_id'],
  title: (args) => `Quitar la HU ${args.hu_id} del plan`,
  preview: async (args, ctx: QaToolContext) => {
    const plan = await planRow(ctx, args.plan_id);
    const { huTitle, cases } = await ctx.scenarios.planScenarios(args.plan_id, args.hu_id);
    return [
      plan,
      { label: 'HU', value: `${args.hu_id} «${huTitle}»` },
      { label: `Se borran ${cases.length} escenarios (no se puede deshacer)`, value: caseList(cases) },
    ];
  },
  run: async (args, ctx: QaToolContext) => {
    await ctx.scenarios.removeUserStory(args.plan_id, args.hu_id);
    return { ok: true, data: `HU ${args.hu_id} quitada del plan ${args.plan_id}.` };
  },
});

export const SCENARIO_TOOLS: ToolDefinition<z.ZodType, QaToolContext>[] = [
  generateScenarios,
  editDraftScenarios,
  saveTestPlan,
  readPlanScenarios,
  editPlanScenarios,
  removeUserStoryFromPlan,
] as unknown as ToolDefinition<z.ZodType, QaToolContext>[];
