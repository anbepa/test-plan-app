import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type { QaEvidenceItem, QaTestRunDetail, QaTestRunSummary, QaToolContext } from '../qa-agent.models';
import { localDate, localDateTime } from '../local-date';
import { stateCounts } from './azure.tools';
import { chatFile, chatFileKind, fileSizeLabel } from '../chat-files';
import { planRow } from './card-rows';

/**
 * Dominio `ejecucion`: Test Runs de la ejecución manual (crear, ver, marcar resultados), guardar como
 * evidencia los archivos del chat, preparar la carga de evidencias a Azure y lanzar el reporte Serenity.
 * El modelo solo indica en qué paso va cada archivo: las imágenes nunca pasan por él.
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
    'Lee un Test Run: fechas, estado y, por escenario (CPn), su resultado, sus notas y cuántas evidencias tiene cargadas en la app. Con cases trae además los pasos de esos escenarios y las evidencias de cada paso.',
  kind: 'read',
  domain: EXECUTION_DOMAIN,
  schema: z.object({
    run_id: runId,
    cases: z.array(z.coerce.number().int().positive()).max(20).optional().describe('Escenarios (CPn) con sus pasos'),
  }),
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
        ...stepLines(run, args.cases),
      ]
        .filter(Boolean)
        .join('\n'),
    };
  },
});

/** Pasos de los escenarios pedidos, numerados como los usa save_run_evidence. */
function stepLines(run: QaTestRunDetail, wanted: number[] = []): string[] {
  return wanted.flatMap((n) => {
    const found = run.cases.find((c) => c.n === n);
    if (!found) return [`\nCP${n}: no existe (hay ${run.cases.length} escenarios).`];
    return [
      `\nPasos del CP${n}:`,
      ...(found.steps ?? []).map(
        (step) =>
          `${step.n}. ${step.action}${step.evidences.length ? ` [evidencias: ${step.evidences.join(', ')}]` : ''}`,
      ),
    ];
  });
}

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

/** Tope por tarjeta: lo que una persona alcanza a revisar antes de aprobar. */
const MAX_EVIDENCES = 20;

export const saveRunEvidence = defineTool({
  name: 'save_run_evidence',
  description:
    'Guarda archivos que el usuario adjuntó en el chat con 📎 como evidencia de un paso de una ejecución manual (Test Run) de la app: imágenes, .csv, .xlsx y texto (.log, .txt). Lee antes los pasos con read_test_run (cases). El escenario y el paso salen de lo que diga el usuario o del nombre del archivo (p. ej. "CP2_paso3.png"); si no está claro, pregúntale. De un log guarda solo las líneas que prueban el resultado (from_line/to_line). Una sola llamada con todos los archivos. Pide aprobación.',
  kind: 'write',
  domain: EXECUTION_DOMAIN,
  schema: z.object({
    run_id: runId,
    evidences: z
      .array(
        z.object({
          file_name: z.string().trim().min(1).max(200).describe('Nombre exacto del archivo adjuntado'),
          case: z.coerce.number().int().positive().describe('Número de escenario (CPn)'),
          step: z.coerce.number().int().positive().describe('Número de paso, de read_test_run'),
          description: z.string().trim().max(300).optional().describe('Qué demuestra (sale en el reporte)'),
          from_line: z.coerce.number().int().positive().optional().describe('Texto: primera línea'),
          to_line: z.coerce.number().int().positive().optional().describe('Texto: última línea'),
          sheet: z.string().trim().max(100).optional().describe('Excel: hoja (por defecto, la primera)'),
        }),
      )
      .min(1)
      .max(MAX_EVIDENCES),
  }),
  argLabels: { run_id: 'Test Run', evidences: 'Evidencias' },
  hiddenArgs: ['run_id', 'evidences'],
  title: (args) =>
    args.evidences.length === 1
      ? `Guardar «${args.evidences[0].file_name}» como evidencia`
      : `Guardar ${args.evidences.length} evidencias en la ejecución`,
  preview: async (args, ctx: QaToolContext) => {
    const items = args.evidences.map((evidence) => evidenceItem(ctx, evidence));
    const [run] = await Promise.all([
      ctx.execution.getRun(args.run_id),
      ctx.execution.addEvidence(args.run_id, items, true),
    ]);
    return [
      { label: 'Ejecución', value: `${run.name} · plan «${run.planTitle}»` },
      ...items.map((item) => evidenceRow(run, item, chatFile(ctx, item.file.name).size)),
    ];
  },
  run: async (args, ctx: QaToolContext) => {
    const items = args.evidences.map((evidence) => evidenceItem(ctx, evidence));
    const { saved, failed } = await ctx.execution.addEvidence(args.run_id, items);
    if (!saved.length) return { ok: false, error: `No se guardó ninguna evidencia. ${failed.join(' · ')}` };
    // Sin la pantalla, las evidencias ya quedaron guardadas: el botón es solo un atajo.
    await ctx.execution
      .runHandoff(args.run_id)
      .then((handoff) => ctx.handoff?.(handoff))
      .catch(() => undefined);
    return {
      ok: true,
      data: [
        `Evidencias guardadas en la ejecución: ${saved.length} de ${items.length}.`,
        ...saved.map((line) => `- ${line}`),
        ...(failed.length ? ['NO se guardaron:', ...failed.map((line) => `- ${line}`)] : []),
      ].join('\n'),
    };
  },
});

interface EvidenceArgs {
  file_name: string;
  case: number;
  step: number;
  description?: string;
  from_line?: number;
  to_line?: number;
  sheet?: string;
}

function evidenceItem(ctx: QaToolContext, args: EvidenceArgs): QaEvidenceItem {
  const file = chatFile(ctx, args.file_name);
  const kind = chatFileKind(file);
  if (kind === 'other') {
    throw new Error(
      `«${file.name}» no se puede guardar como evidencia: solo imágenes, .csv, .xlsx y texto (.log, .txt)`,
    );
  }
  const { from_line: from = 1, to_line: to = Number.MAX_SAFE_INTEGER } = args;
  if (to < from) throw new Error(`Las líneas de «${file.name}» van al revés: ${from}-${to}`);
  return {
    file,
    kind,
    case: args.case,
    step: args.step,
    description: args.description,
    ...(kind === 'text' && (args.from_line || args.to_line) ? { lines: { from, to } } : {}),
    ...(kind === 'excel' && args.sheet ? { sheet: args.sheet } : {}),
  };
}

/** Quien aprueba ve el escenario y el paso por su texto, no solo por su número. */
function evidenceRow(run: QaTestRunDetail, item: QaEvidenceItem, size: number): { label: string; value: string } {
  const tc = run.cases.find((c) => c.n === item.case);
  const step = tc?.steps?.find((s) => s.n === item.step);
  const { lines, sheet, description, file } = item;
  const part = lines ? ` · líneas ${lines.from} a ${Math.min(lines.to, 999_999)}` : sheet ? ` · hoja «${sheet}»` : '';
  return {
    label: `${file.name} (${fileSizeLabel(size)}${part})`,
    value: [
      `CP${item.case}. ${tc?.title ?? ''}`,
      `Paso ${item.step}. ${step?.action ?? ''}`,
      description ? `Descripción: ${description}` : '',
      step?.evidences.includes(file.name)
        ? '⚠️ Ese paso ya tiene una evidencia con el mismo nombre: quedarían las dos.'
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

export const openEvidenceUpload = defineTool({
  name: 'open_evidence_upload',
  description:
    'Prepara la carga a AZURE de las evidencias de un Test Run: deja un botón en el chat que abre la ejecución con la ventana "Cargar evidencias" abierta y el Test Plan de Azure lleno. El usuario elige los archivos y confirma allí (los archivos no pasan por el agente). Necesita el id del plan de Azure: el que da find_hu_test_plans («Plan Evidencia Pruebas»); no lo busques en el módulo Test Plans.',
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
  saveRunEvidence,
  openEvidenceUpload,
  generateSerenityReport,
] as unknown as ToolDefinition<z.ZodType, QaToolContext>[];
