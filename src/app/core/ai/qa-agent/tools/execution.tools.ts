import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type { QaTestRunSummary, QaToolContext } from '../qa-agent.models';
import { localDate, localDateTime } from '../local-date';
import { stateCounts } from './azure.tools';
import { planRow } from './card-rows';

/**
 * Dominio `ejecucion`: Test Runs de la ejecución manual (crear, ver, marcar resultados), preparar la
 * carga de evidencias en su pantalla y lanzar el reporte Serenity. Los archivos de evidencia nunca
 * pasan por el modelo: el agente abre la pantalla "Cargar evidencias" ya lista y el usuario sube los
 * archivos desde su navegador.
 */

export const EXECUTION_DOMAIN = 'ejecucion';

const runId = z.string().trim().min(3).max(64).describe('Id del Test Run (tr-…), de list_test_runs');
const STATUS_LABEL: Record<string, string> = {
  pending: 'Pendiente',
  'in-progress': 'En curso',
  completed: 'Pasó',
  failed: 'Falló',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/** Número de la HU; si solo queda su identificador interno, es que ya no está en ningún plan. */
const huLabel = (r: QaTestRunSummary) =>
  `${UUID.test(r.huId) ? '(HU que ya no está en un plan)' : r.huId} ${r.huTitle}`;

function runRow(r: QaTestRunSummary): string {
  return `| ${r.id} | ${r.name} | ${localDate(r.createdAt)} | ${localDate(r.updatedAt)} | ${r.status} | ${r.completed}/${r.total} | ${r.failed || 0} | ${huLabel(r)} | ${r.planTitle} |`;
}

const MAX_RUNS = 60;

export const listTestRuns = defineTool({
  name: 'list_test_runs',
  description:
    'Lista los Test Runs (ejecuciones manuales) del usuario, los más nuevos primero, opcionalmente de una HU: fechas, estado, cuántos escenarios pasaron y cuántos fallaron. Basta para saber cuáles tienen fallos o cuál es la más reciente, sin leerlas una por una.',
  kind: 'read',
  domain: EXECUTION_DOMAIN,
  schema: z.object({ hu_id: z.string().trim().max(64).optional().describe('Id de la HU para filtrar') }),
  run: async (args, ctx: QaToolContext) => {
    const runs = await ctx.execution.listRuns(args.hu_id);
    if (!runs.length) return { ok: true, data: 'No hay Test Runs.' };
    const byState: Record<string, number> = {};
    for (const { status } of runs) byState[status] = (byState[status] ?? 0) + 1;
    return {
      ok: true,
      data: [
        `TOTAL: ${runs.length} (${stateCounts(byState)})${runs.length > MAX_RUNS ? ` (se muestran las ${MAX_RUNS} más nuevas)` : ''}. El plan es el nombre que tenía al crear la ejecución.`,
        '',
        '| Id | Nombre | Creada | Actualizada | Estado | Pasaron | Fallaron | HU | Plan |',
        '|---|---|---|---|---|---|---|---|---|',
        ...runs.slice(0, MAX_RUNS).map(runRow),
      ].join('\n'),
    };
  },
});

export const readTestRun = defineTool({
  name: 'read_test_run',
  description:
    'Lee un Test Run: fechas, estado y, por escenario (CPn), su resultado, sus notas y cuántas evidencias tiene cargadas en la app.',
  kind: 'read',
  domain: EXECUTION_DOMAIN,
  schema: z.object({ run_id: runId }),
  run: async (args, ctx: QaToolContext) => {
    const run = await ctx.execution.getRun(args.run_id);
    const cases = run.cases.map(
      (c) =>
        `| CP${c.n} | ${c.title} | ${STATUS_LABEL[c.status] || c.status} | ${c.evidences ?? 0} | ${c.notes || ''} |`,
    );
    const evidences = run.cases.reduce((count, c) => count + (c.evidences ?? 0), 0);
    return {
      ok: true,
      data: [
        `Test Run ${run.id} «${run.name}» · ${run.status} · ${run.completed}/${run.total} · HU ${huLabel(run)} · plan «${run.planTitle}» (${run.planId})`,
        `Creada: ${localDateTime(run.createdAt) || '?'} · Actualizada: ${localDateTime(run.updatedAt) || '?'} · Evidencias en la app: ${evidences}`,
        run.orphan ? 'Su plan o su HU ya no existen en la app: solo quedan estos resultados.' : '',
        run.executionId ? '' : 'Todavía no tiene resultados guardados.',
        '| CP | Escenario | Resultado | Evidencias | Notas |',
        '|---|---|---|---|---|',
        ...cases,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  },
});

export const createTestRun = defineTool({
  name: 'create_test_run',
  description:
    'Crea un Test Run (ejecución manual) para una HU de un plan de la app, con todos sus escenarios o solo los números indicados. Pide aprobación.',
  kind: 'write',
  domain: EXECUTION_DOMAIN,
  schema: z.object({
    plan_id: z.string().trim().min(1).max(64).describe('Id del plan de la app'),
    hu_id: z.string().trim().min(1).max(64).describe('Id de la HU en el plan'),
    name: z.string().trim().min(1).max(200).describe('Nombre del Test Run'),
    notes: z.string().trim().max(2000).optional(),
    cases: z
      .array(z.number().int().positive())
      .max(200)
      .optional()
      .describe('Números de escenario (CPn); vacío = todos'),
  }),
  argLabels: { plan_id: 'Plan', hu_id: 'HU', name: 'Nombre', notes: 'Notas', cases: 'Escenarios' },
  hiddenArgs: ['plan_id', 'cases'],
  title: (args) => `Crear el Test Run «${args.name}»`,
  preview: async (args, ctx: QaToolContext) => {
    const plan = await planRow(ctx, args.plan_id);
    const { cases } = await ctx.scenarios.planScenarios(args.plan_id, args.hu_id);
    const wanted = args.cases?.length ? args.cases : cases.map((_, i) => i + 1);
    const missing = wanted.filter((n) => !cases[n - 1]);
    if (missing.length) throw new Error(`La HU tiene ${cases.length} escenarios: no existe CP${missing.join(', CP')}`);
    return [
      plan,
      {
        label: `Escenarios (${wanted.length} de ${cases.length})`,
        value: wanted.map((n) => `CP${n}. ${cases[n - 1].title}`).join('\n'),
      },
    ];
  },
  run: async (args, ctx: QaToolContext) => {
    const run = await ctx.execution.createRun({
      planId: args.plan_id,
      huId: args.hu_id,
      name: args.name,
      notes: args.notes,
      cases: args.cases,
    });
    return { ok: true, data: `Test Run creado: ${run.id} «${run.name}» con ${run.total} escenarios.` };
  },
});

export const updateTestResults = defineTool({
  name: 'update_test_results',
  description:
    'Marca el resultado de escenarios de un Test Run: completed (pasó), failed (falló), in-progress o pending, con nota opcional. Lee antes con read_test_run. Pide aprobación.',
  kind: 'write',
  domain: EXECUTION_DOMAIN,
  schema: z.object({
    run_id: runId,
    results: z
      .array(
        z.object({
          case: z.number().int().positive().describe('Número de escenario (CPn)'),
          status: z.enum(['pending', 'in-progress', 'completed', 'failed']),
          notes: z.string().trim().max(2000).optional(),
        }),
      )
      .min(1)
      .max(100),
  }),
  argLabels: { run_id: 'Test Run', results: 'Resultados' },
  hiddenArgs: ['results'],
  title: (args) => `Marcar resultados en ${args.run_id}`,
  preview: async (args, ctx: QaToolContext) => {
    const r = await ctx.execution.updateResults(args.run_id, args.results, true);
    return [
      { label: 'Cambios', value: r.changes.join('\n') },
      { label: 'Queda', value: `${r.status} · ${r.completed}/${r.total}` },
    ];
  },
  run: async (args, ctx: QaToolContext) => {
    const r = await ctx.execution.updateResults(args.run_id, args.results);
    return {
      ok: true,
      data: `Resultados guardados (${r.status}, ${r.completed}/${r.total}).\n${r.changes.join('\n')}`,
    };
  },
});

export const openEvidenceUpload = defineTool({
  name: 'open_evidence_upload',
  description:
    'Prepara la carga de evidencias de un Test Run a Azure: deja un botón en el chat que abre la ejecución con la ventana "Cargar evidencias" abierta y el Test Plan de Azure lleno. El usuario elige los archivos y confirma allí (los archivos no pasan por el agente). Necesita el id del plan de Azure: el que da find_hu_test_plans («Plan Evidencia Pruebas»); no lo busques en el módulo Test Plans.',
  kind: 'read',
  domain: EXECUTION_DOMAIN,
  schema: z.object({
    run_id: runId,
    azure_test_plan_id: z.coerce
      .number()
      .int()
      .positive()
      .max(9_999_999_999)
      .describe('Id del plan de Azure (find_hu_test_plans)'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const handoff = await ctx.execution.evidenceHandoff(args.run_id, args.azure_test_plan_id);
    if (!ctx.handoff) return { ok: false, error: 'Esta vista no puede abrir otras pantallas.' };
    ctx.handoff(handoff);
    return {
      ok: true,
      data: `Listo: en el chat quedó el botón «${handoff.label}». Al abrirlo, el usuario elige los archivos y confirma la carga.`,
    };
  },
});

export const generateSerenityReport = defineTool({
  name: 'generate_serenity_report',
  description:
    'Lanza el reporte Serenity de un Test Run (dispara el pipeline de reportes en Azure con los resultados y evidencias). Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: EXECUTION_DOMAIN,
  schema: z.object({ run_id: runId }),
  argLabels: { run_id: 'Test Run' },
  title: (args) => `Lanzar el reporte Serenity de ${args.run_id}`,
  preview: async (args, ctx: QaToolContext) => {
    const run = await ctx.execution.getRun(args.run_id);
    return [
      { label: 'Ejecución', value: `${run.name} · plan «${run.planTitle}»` },
      { label: 'Resultados', value: `${run.completed} de ${run.total} pasaron · ${run.failed || 0} fallaron` },
    ];
  },
  run: async (args, ctx: QaToolContext) => ({ ok: true, data: await ctx.execution.generateSerenity(args.run_id) }),
});

export const EXECUTION_TOOLS = [
  listTestRuns,
  readTestRun,
  createTestRun,
  updateTestResults,
  openEvidenceUpload,
  generateSerenityReport,
] as unknown as ToolDefinition<z.ZodType, QaToolContext>[];
