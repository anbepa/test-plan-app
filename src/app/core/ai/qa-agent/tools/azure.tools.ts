import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import { QA_AGENT_BUDGET } from '@core/config/qa-agent-prompts.config';
import type {
  QaHuPlanItem,
  QaHuTestPlans,
  QaTestPlanDetail,
  QaToolContext,
  QaWorkItemDetail,
  QaWorkItemList,
} from '../qa-agent.models';
import { localDateTime } from '../local-date';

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

export function withNote(text: string, note?: string): string {
  return note ? `${text} ${note}` : text;
}

/** «Closed: 100, Resolved: 43»: el conteo lo hace la app, porque los modelos cuentan mal las filas de una tabla. */
export function stateCounts(byState: Record<string, number> = {}): string {
  return Object.entries(byState)
    .sort((a, b) => b[1] - a[1])
    .map(([state, count]) => `${state}: ${count}`)
    .join(', ');
}

/** Encabezado de una lista: total real, cuántos por estado y cuántos se muestran. */
export function listHeader({ items, total, byState, note }: QaWorkItemList): string {
  const states = stateCounts(byState);
  const shown =
    total === undefined
      ? `Se muestran ${items.length}; puede haber más (Azure no dio el total).`
      : total > items.length
        ? `TOTAL: ${total}${states ? ` (${states})` : ''}. La tabla muestra solo ${items.length}: para contar usa el TOTAL.`
        : `TOTAL: ${total}${states ? ` (${states})` : ''}.`;
  return [shown, note].filter(Boolean).join(' ');
}

export const searchWorkItems = defineTool({
  name: 'search_work_items',
  description:
    'Busca work items de Azure DevOps (HU, bugs, tareas) por texto del título, tipo, estado, iteración, área o asignado. Devuelve el total, cuántos hay en cada estado y la lista (id, tipo, estado y título).',
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    text: shortText(200).optional().describe('Palabras del título, completas y con sus tildes (o un id)'),
    type: shortText(60).optional().describe('Tipo: "User Story", "Bug", "Task", "Test Plan"…'),
    state: shortText(60).optional().describe('Estado: "Active", "Closed"…'),
    iteration: shortText(200)
      .optional()
      .describe(
        'Iteración: ruta completa, solo el nombre («Sprint 260»), @CurrentIteration (sprint actual) o @CurrentIteration - 1 (el anterior)',
      ),
    area: shortText(200).optional().describe('Área: ruta completa o solo el nombre («EQU0903 - BRAINSTORM»)'),
    assigned_to: shortText(120).optional().describe('Nombre o correo de la persona asignada; @Me = el usuario'),
    top: z.number().int().min(1).max(QA_AGENT_BUDGET.maxListItems).optional().describe('Máximo de resultados'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const found = await ctx.azure.searchWorkItems({
      text: args.text,
      type: args.type,
      state: args.state,
      iteration: args.iteration,
      area: args.area,
      assignedTo: args.assigned_to,
      top: args.top ?? 15,
    });
    if (!found.items.length) return { ok: true, data: withNote('Sin resultados para esos filtros.', found.note) };
    const rows = found.items.map((w) => `| ${w.id} | ${w.type} | ${w.state} | ${w.title} | ${w.assignedTo || ''} |`);
    return {
      ok: true,
      data: [
        listHeader(found),
        '',
        '| Id | Tipo | Estado | Título | Asignado |',
        '|---|---|---|---|---|',
        ...rows,
      ].join('\n'),
    };
  },
});

export const getWorkItem = defineTool({
  name: 'get_work_item',
  description:
    'Lee un work item de Azure DevOps por id: título, tipo, estado, quién lo creó y sus fechas (creación, cambio de estado, cierre), descripción, criterios de aceptación y relaciones: links, adjuntos y work items enlazados (bugs, tareas, padre) con su tipo, título y estado.',
  kind: 'read',
  domain: 'azure',
  schema: z.object({ id: id.describe('Id numérico del work item') }),
  run: async (args, ctx: QaToolContext) => ({ ok: true, data: describeWorkItem(await ctx.azure.getWorkItem(args.id)) }),
});

export const searchTestPlans = defineTool({
  name: 'search_test_plans',
  description:
    'Busca en el MÓDULO «Test Plans» de Azure DevOps (suites y casos) por nombre. OJO: cuando el usuario dice «plan de pruebas» de una HU se refiere al work item tipo «Plan Evidencia Pruebas»; para eso usa find_hu_test_plans.',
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
    const rows = plans.map(
      (p) => `| ${p.id} | ${p.name} | ${p.state || ''} | ${p.iteration || ''} | ${p.project || ''} |`,
    );
    return {
      ok: true,
      data: ['| Id | Nombre | Estado | Iteración | Proyecto |', '|---|---|---|---|---|', ...rows].join('\n'),
    };
  },
});

export const findHuTestPlans = defineTool({
  name: 'find_hu_test_plans',
  description:
    '¿Qué plan de pruebas tiene una HU en Azure? Busca los work items de plan de pruebas (tipo «Plan Evidencia Pruebas») que cubren la HU: los que la mencionan por id o título en su descripción o título, los hijos de su épica y los relacionados. Úsala siempre que pregunten por el plan de pruebas de una HU en Azure.',
  kind: 'read',
  domain: 'azure',
  schema: z.object({
    hu_id: id.describe('Id de la HU (work item)'),
    project: projectArg,
  }),
  run: async (args, ctx: QaToolContext) => ({
    ok: true,
    data: describeHuTestPlans(await ctx.azure.huTestPlans(args.hu_id, args.project)),
  }),
});

export function describeHuTestPlans(r: QaHuTestPlans): string {
  const epic = r.ancestors.map((a) => `${a.type} ${a.id}: ${a.title}`).join(' › ');
  const head = [`# Planes de prueba de la HU ${r.hu.id}: ${r.hu.title}`, epic ? `Padres: ${epic}` : 'Sin padre.'];
  const covering = r.plans.filter((p) => p.mentionsHu);
  const others = r.plans.filter((p) => !p.mentionsHu);
  if (!r.plans.length) {
    return [
      ...head,
      '\nNo se encontró ningún work item de plan de pruebas que mencione la HU, ni entre los hijos de su épica ni entre sus relacionados (no hace falta buscar más).',
    ].join('\n');
  }
  const row = (p: QaHuPlanItem) =>
    `| ${p.id} | ${p.title} | ${p.type} | ${p.state || ''} | ${(p.iteration || '').split('\\').pop()} | ${p.reasons.join('; ')} |`;
  const table = (list: QaHuPlanItem[]) => [
    '| Id | Título | Tipo | Estado | Iteración | Por qué |',
    '|---|---|---|---|---|---|',
    ...list.map(row),
  ];
  const out = [...head];
  if (covering.length) {
    out.push(`\n## Planes que cubren la HU (${covering.length})`, ...table(covering));
    for (const p of covering.filter((x) => x.scope)) out.push(`\nAlcance de la HU en el plan ${p.id}: ${p.scope}`);
  } else {
    out.push(
      '\nNingún plan menciona la HU por id o título (ya se buscó en el título y la descripción de todos los planes de evidencia: no hace falta buscar más).',
    );
  }
  if (others.length)
    out.push(`\n## Otros planes de la épica o relacionados (no mencionan la HU) (${others.length})`, ...table(others));
  return out.join('\n');
}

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
  findHuTestPlans,
  searchTestPlans,
  getTestPlan,
] as ToolDefinition<z.ZodType, QaToolContext>[];

export function describeWorkItem(w: QaWorkItemDetail): string {
  const relations = w.relations.map((r) =>
    r.item
      ? `- ${r.rel}: ${r.item.type} ${r.item.id} «${r.item.title}» (${r.item.state})`
      : `- ${r.rel}: ${r.name ? `${r.name} — ` : ''}${r.url}`,
  );
  const dates = [
    w.createdAt ? `Creado: ${localDateTime(w.createdAt)}${w.createdBy ? ` por ${w.createdBy}` : ''}` : '',
    w.stateChangedAt ? `Último cambio de estado: ${localDateTime(w.stateChangedAt)}` : '',
    w.closedAt ? `Cerrado: ${localDateTime(w.closedAt)}` : '',
    w.changedAt ? `Última edición: ${localDateTime(w.changedAt)}` : '',
  ].filter(Boolean);
  return [
    `# ${w.type} ${w.id}: ${w.title}`,
    `Estado: ${w.state}${w.assignedTo ? ` · Asignado: ${w.assignedTo}` : ''}${w.iteration ? ` · Iteración: ${w.iteration}` : ''}`,
    w.areaPath ? `Área: ${w.areaPath}` : '',
    `Etiquetas: ${w.tags || 'ninguna'} · Prioridad: ${w.priority || 'sin valor'}`,
    dates.join(' · '),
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
