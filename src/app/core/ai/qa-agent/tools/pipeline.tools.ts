import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type {
  QaPipelineDiagnosis,
  QaPipelineRun,
  QaReleaseDiagnosis,
  QaReleaseRun,
  QaRunList,
  QaToolContext,
} from '../qa-agent.models';
import { compactJson } from './azure-explore.tools';
import { numericId } from './azure.tools';
import { localDateTime } from '../local-date';

/**
 * Dominio `pipelines`: entender una ejecución a partir de su URL (o id), ver por qué falló, leer
 * logs y el YAML del pipeline para proponer mejoras. Solo lectura: no lanza pipelines.
 */
export const PIPELINES_DOMAIN = 'pipelines';

export interface PipelineRef {
  /** build = pipeline YAML / de build; release = pipeline clásico de Release. */
  kind?: 'build' | 'release';
  project?: string;
  buildId?: number;
  releaseId?: number;
  /** Ambiente del release (environmentId de _releaseProgress). */
  environmentId?: number;
  definitionId?: number;
}

/** Saca proyecto, buildId y definitionId de una URL de Azure DevOps (web o API). */
export function parsePipelineUrl(raw: string): PipelineRef {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('No es una URL válida.');
  }
  // Proxy corporativo (Defender for Cloud Apps): "org.visualstudio.com.mcas.ms" → "org.visualstudio.com".
  const host = url.hostname.toLowerCase().replace(/\.mcas\.ms$/, '');
  const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (host === 'dev.azure.com' || host === 'vsrm.dev.azure.com') segments.shift();
  else if (!host.endsWith('.visualstudio.com')) throw new Error('La URL no es de Azure DevOps.');
  const project = segments[0] && !segments[0].startsWith('_') ? segments[0] : undefined;
  const num = (value: string | null | undefined) => (value && /^\d{1,10}$/.test(value) ? Number(value) : undefined);
  const param = (name: string) => num(url.searchParams.get(name));

  const isRelease =
    host.startsWith('vsrm.') ||
    host.includes('.vsrm.') ||
    segments.some((s) => /^_release/i.test(s)) ||
    /_apis\/release\//i.test(url.pathname);
  if (isRelease) {
    const apiRelease = url.pathname.match(/_apis\/release\/releases\/(\d+)/i);
    const apiDefinition = url.pathname.match(/_apis\/release\/definitions\/(\d+)/i);
    const ref: PipelineRef = {
      kind: 'release',
      project,
      releaseId: param('releaseId') ?? num(apiRelease?.[1]),
      environmentId: param('environmentId') ?? num(url.pathname.match(/\/environments\/(\d+)/i)?.[1]),
      definitionId: param('definitionId') ?? num(apiDefinition?.[1]),
    };
    if (!ref.releaseId && !ref.definitionId) {
      throw new Error('La URL de Release no trae releaseId ni definitionId (ábrela desde el release o el pipeline).');
    }
    return ref;
  }
  const apiBuild = url.pathname.match(/_apis\/build\/builds\/(\d+)/i);
  const apiRun = url.pathname.match(/_apis\/pipelines\/(\d+)\/runs\/(\d+)/i);
  const ref: PipelineRef = {
    kind: 'build',
    project,
    buildId: param('buildId') ?? num(apiBuild?.[1]) ?? num(apiRun?.[2]),
    definitionId: param('definitionId') ?? num(apiRun?.[1]),
  };
  if (!ref.buildId && !ref.definitionId) {
    throw new Error('La URL no trae buildId ni definitionId (ábrela desde la ejecución o el pipeline en Azure).');
  }
  return ref;
}

function runLine(b: QaPipelineRun): string {
  return `| ${b.id} | ${b.number || ''} | ${b.result || b.status || ''} | ${(b.branch || '').replace('refs/heads/', '')} | ${b.reason || ''} | ${localDateTime(b.finished || b.started)} |`;
}

export function describeDiagnosis(d: QaPipelineDiagnosis): string {
  const b = d.build;
  const lines = [
    `# Ejecución ${b.id} (${b.number || ''}) de «${b.pipeline?.name || '?'}» (pipeline ${b.pipeline?.id ?? '?'}) · proyecto ${d.project}`,
    `Estado: ${b.status || '?'} · Resultado: ${b.result || 'en curso'} · Rama: ${b.branch || '?'} · Commit: ${b.commit || '?'} · Motivo: ${b.reason || '?'} · Lanzado por: ${b.requestedFor || '?'}`,
    `Inicio: ${localDateTime(b.started) || '?'} · Fin: ${localDateTime(b.finished) || '?'}${b.url ? ` · ${b.url}` : ''}`,
    `Repositorio: ${b.repository?.name || '?'}${d.yamlFile ? ` · YAML: ${d.yamlFile}` : ''}`,
  ];
  if (d.validationErrors?.length) {
    lines.push(
      `\n## Causa: la ejecución no arrancó porque el pipeline no es válido (no hay pasos ni logs)\n- ${d.validationErrors.join('\n- ')}`,
    );
  }
  if (d.stages.length)
    lines.push(`\n## Etapas\n${d.stages.map((s) => `- ${s.name}: ${s.result || s.state || '?'}`).join('\n')}`);
  if (d.failedSteps.length) {
    lines.push('\n## Pasos fallidos');
    for (const step of d.failedSteps) {
      lines.push(
        `### ${step.job ? `${step.job} › ` : ''}${step.name} (${step.result || '?'})${step.logId ? ` · log ${step.logId}` : ''}${step.logLines ? ` · ${step.logLines} líneas` : ''}`,
      );
      lines.push(...stepLogBlocks(step));
    }
  } else if (b.result && b.result !== 'succeeded' && !d.validationErrors?.length) {
    lines.push('\nNo hay pasos con error en la línea de tiempo (puede haberse cancelado o no haber arrancado).');
  }
  if (d.warnings.length) lines.push(`\n## Advertencias\n- ${d.warnings.join('\n- ')}`);
  return lines.join('\n');
}

/** Errores, líneas de error de todo el log y el final del log de un paso. */
function stepLogBlocks(step: { errors: string[]; logHighlights?: string; logTail?: string }): string[] {
  const out: string[] = [];
  if (step.errors.length) out.push(`Errores reportados por la tarea:\n- ${step.errors.join('\n- ')}`);
  if (step.logHighlights)
    out.push(`Líneas de error encontradas en todo el log:\n\`\`\`\n${step.logHighlights}\n\`\`\``);
  else if (step.logTail) out.push('(No se encontraron líneas de error típicas en el log; revisa el final.)');
  if (step.logTail) out.push(`Final del log:\n\`\`\`\n${step.logTail}\n\`\`\``);
  return out;
}

function releaseLine(r: QaReleaseRun): string {
  const envs = r.environments.map((e) => `${e.name}: ${e.status}`).join(', ');
  return `| ${r.id} | ${r.name || ''} | ${r.status || ''} | ${envs} | ${r.artifact?.branch || ''} | ${localDateTime(r.created)} |`;
}

const RUN_HEADER = ['| Id | Número | Resultado | Rama | Motivo | Fecha |', '|---|---|---|---|---|---|'];
const RELEASE_HEADER = ['| Id | Release | Estado | Ambientes | Rama | Fecha |', '|---|---|---|---|---|---|'];

/** Agrega a la tabla el pipeline y el proyecto de cada fila (listas de varios pipelines). */
function withPipeline(
  [titles, line]: readonly string[],
  rows: readonly (readonly [string, Pick<QaPipelineRun, 'pipeline' | 'project'>])[],
): string[] {
  return [
    `${titles} Pipeline | Proyecto |`,
    `${line}---|---|`,
    ...rows.map(
      ([row, run]) => `${row} ${run.pipeline?.name ?? '?'} (${run.pipeline?.id ?? '?'}) | ${run.project ?? ''} |`,
    ),
  ];
}

export function describeReleaseDiagnosis(d: QaReleaseDiagnosis): string {
  const r = d.release;
  const lines = [
    `# Release ${r.id} (${r.name || ''}) de «${r.pipeline?.name || '?'}» (pipeline de Release ${r.pipeline?.id ?? '?'}) · proyecto ${d.project}`,
    `Estado: ${r.status || '?'} · Motivo: ${r.reason || '?'} · Creado: ${localDateTime(r.created) || '?'} por ${r.createdBy || '?'}${r.url ? ` · ${r.url}` : ''}`,
    r.artifact
      ? `Artefacto: ${r.artifact.name || '?'} ${r.artifact.version || ''} · Rama: ${r.artifact.branch || '?'}`
      : '',
    `\n## Ambientes\n${
      d.environments
        .map(
          (e) =>
            `- ${e.name}${e.id ? ` (environmentId ${e.id})` : ''}: ${e.status}${e.failed ? ' ⚠' : ''}${
              d.focusEnvironmentId && e.id === d.focusEnvironmentId ? ' ← el de la URL' : ''
            }`,
        )
        .join('\n') || 'Sin ambientes.'
    }`,
  ];
  if (d.failedSteps.length) {
    lines.push('\n## Tareas fallidas o con problemas');
    for (const step of d.failedSteps) {
      const ids =
        step.environmentId && step.phaseId && step.taskId
          ? ` · ids para get_release_log: environment_id ${step.environmentId}, phase_id ${step.phaseId}, task_id ${step.taskId}`
          : '';
      lines.push(
        `### ${step.environment ? `${step.environment} › ` : ''}${step.job ? `${step.job} › ` : ''}${step.name} (${step.result || '?'})${step.logLines ? ` · ${step.logLines} líneas` : ''}${ids}`,
      );
      lines.push(...stepLogBlocks(step));
    }
  } else if (d.environments.some((e) => e.failed)) {
    lines.push('\nNo hay tareas con error registradas (puede haberse rechazado una aprobación o cancelado).');
  }
  if (d.tasks?.length) {
    lines.push(
      `\n## Todas las tareas (último intento)\n| Ambiente | Tarea | Estado | environment_id | phase_id | task_id |\n|---|---|---|---|---|---|\n${d.tasks
        .map(
          (t) =>
            `| ${t.environment || ''} | ${t.name || ''} | ${t.status || ''} | ${t.environmentId} | ${t.phaseId} | ${t.taskId} |`,
        )
        .join('\n')}`,
    );
  }
  return lines.filter(Boolean).join('\n');
}

const project = z
  .string()
  .trim()
  .max(64)
  .optional()
  .describe('Proyecto de Azure DevOps; si no lo sabes, omítelo: se busca en todos');

export const inspectPipeline = defineTool({
  name: 'inspect_pipeline',
  description:
    'Analiza un pipeline de Azure DevOps (YAML/build o clásico de Release) a partir de su URL (de la ejecución, del release, de los logs de un ambiente o del pipeline; también por el proxy .mcas.ms) o de su id: estado, etapas o ambientes, pasos fallidos con sus errores, las líneas de error encontradas en TODO el log (Gradle, Maven, pruebas, excepciones) y el final del log, rama, commit y archivo YAML. Si la URL es del pipeline (definitionId), revisa su última ejecución y lista las recientes.',
  kind: 'read',
  domain: PIPELINES_DOMAIN,
  schema: z
    .object({
      url: z.string().trim().max(1000).optional().describe('URL de Azure DevOps de la ejecución o del pipeline'),
      build_id: numericId().optional().describe('Id de la ejecución de build (buildId)'),
      release_id: numericId().optional().describe('Id del release (pipelines clásicos de Release)'),
      environment_id: numericId().optional().describe('Ambiente del release a revisar (environmentId)'),
      kind: z.enum(['build', 'release']).optional().describe('Tipo de pipeline si solo das definition_id'),
      definition_id: numericId().optional().describe('Id del pipeline (definitionId)'),
      project,
    })
    .refine((v) => v.url || v.build_id || v.release_id || v.definition_id, {
      message: 'Indica url, build_id, release_id o definition_id',
    }),
  run: async (args, ctx: QaToolContext) => {
    const ref: PipelineRef = args.url ? parsePipelineUrl(args.url) : {};
    const projectName = args.project || ref.project;
    const kind = args.kind ?? ref.kind;
    const definitionId = args.definition_id ?? ref.definitionId;
    const buildId = args.build_id ?? ref.buildId;
    const releaseId = args.release_id ?? ref.releaseId;
    const environmentId = args.environment_id ?? ref.environmentId;

    if (releaseId)
      return {
        ok: true,
        data: describeReleaseDiagnosis(await ctx.azure.releaseRun(releaseId, projectName, environmentId)),
      };
    if (buildId) {
      const run = await ctx.azure.pipelineRun(buildId, projectName).catch((error: unknown) => {
        if (ref.buildId) throw error;
        const reason = error instanceof Error ? error.message : 'No se pudo leer la ejecución.';
        throw new Error(`${reason} Si ${buildId} es el número del pipeline y no el de una corrida, usa definition_id.`);
      });
      return { ok: true, data: describeDiagnosis(run) };
    }

    // Solo el pipeline: su última ejecución (build; si no tiene, se busca como Release).
    if (kind !== 'release') {
      const runs = await ctx.azure.pipelineRuns({ definitionId, top: 8, project: projectName });
      if (runs.builds.length) {
        const latest = await ctx.azure.pipelineRun(runs.builds[0].id, runs.project);
        const table = [...RUN_HEADER, ...runs.builds.map(runLine)];
        return { ok: true, data: `## Ejecuciones recientes\n${table.join('\n')}\n\n${describeDiagnosis(latest)}` };
      }
      // Solo la URL asegura que es de build; con un id suelto, el modelo pudo suponerlo.
      if (ref.kind === 'build') return { ok: true, data: `El pipeline ${definitionId} no tiene ejecuciones de build.` };
    }
    const releases = await ctx.azure.releaseRuns({ definitionId, top: 8, project: projectName });
    if (!releases.releases.length)
      return {
        ok: true,
        data: `El pipeline ${definitionId} no tiene ejecuciones (ni de build ni de Release) en: ${releases.project}.`,
      };
    const latest = await ctx.azure.releaseRun(releases.releases[0].id, releases.project);
    return {
      ok: true,
      data: `## Releases recientes\n${[...RELEASE_HEADER, ...releases.releases.map(releaseLine)].join('\n')}\n\n${describeReleaseDiagnosis(latest)}`,
    };
  },
});

/** Una lista a medias debe decirlo: si no, el modelo concluye que no hay más. */
function incomplete({ unavailable }: QaRunList): string {
  return unavailable?.length
    ? ` OJO: no respondió ${unavailable.join(' ni ')}, así que falta lo de ese proyecto. No concluyas que no hay ejecuciones: repite la consulta con project.`
    : '';
}

const scopeLabel = ({ mine }: { mine?: boolean }) =>
  mine ? ' (solo las que lanzó el usuario)' : ' (de todos los equipos de la organización)';

export const pipelineRuns = defineTool({
  name: 'list_pipeline_runs',
  description:
    'Lista las últimas ejecuciones de un pipeline, opcionalmente de una rama: para ver si falla siempre o desde cuándo. Sin definition_id trae las de TODOS los equipos (en una organización grande, miles al día): si preguntan por sus pipelines o por «los pipelines» sin decir cuál, usa mine=true y dilo en la respuesta. Filtra con result y days en vez de leer la lista entera.',
  kind: 'read',
  domain: PIPELINES_DOMAIN,
  schema: z.object({
    definition_id: numericId().optional().describe('Id del pipeline'),
    kind: z.enum(['build', 'release']).optional().describe('release = pipeline clásico de Release'),
    branch: z.string().trim().max(200).optional().describe('Rama (main, feature/x…)'),
    result: z.enum(['failed', 'succeeded', 'canceled']).optional().describe('Solo las que terminaron así'),
    days: z.number().int().min(1).max(365).optional().describe('Solo las de los últimos N días'),
    mine: z.boolean().optional().describe('true = solo las que lanzó el usuario'),
    top: z.number().int().min(1).max(20).optional(),
    project,
  }),
  run: async (args, ctx: QaToolContext) => {
    const filter = {
      definitionId: args.definition_id,
      top: args.top ?? 10,
      project: args.project,
      result: args.result,
      days: args.days,
      mine: args.mine || undefined,
    };
    if (args.kind === 'release') {
      const r = await ctx.azure.releaseRuns(filter);
      if (!r.releases.length) return { ok: true, data: `Sin releases para ese filtro.${incomplete(r)}` };
      return {
        ok: true,
        data: args.definition_id
          ? [`Proyecto ${r.project}`, ...RELEASE_HEADER, ...r.releases.map(releaseLine)].join('\n')
          : [
              `Los más recientes de ${r.project}${scopeLabel(args)}${incomplete(r)}`,
              ...withPipeline(
                RELEASE_HEADER,
                r.releases.map((x) => [releaseLine(x), x] as const),
              ),
            ].join('\n'),
      };
    }
    const runs = await ctx.azure.pipelineRuns({ ...filter, branch: args.branch });
    if (!runs.builds.length) {
      return {
        ok: true,
        data: `Sin ejecuciones de build para ese filtro. Los pipelines de Release se consultan aparte: kind "release".${incomplete(runs)}`,
      };
    }
    // Sin pipeline pedido, cada fila puede ser de uno distinto: hay que decir de cuál.
    if (!args.definition_id) {
      const rows = runs.builds.map((b) => [runLine(b), b] as const);
      return {
        ok: true,
        data: [
          `Las más recientes de ${runs.project}${scopeLabel(args)}${incomplete(runs)}`,
          ...withPipeline(RUN_HEADER, rows),
        ].join('\n'),
      };
    }
    const name = runs.builds[0].pipeline?.name;
    return {
      ok: true,
      data: [
        `${name ? `Pipeline «${name}» · ` : ''}proyecto ${runs.project}`,
        ...RUN_HEADER,
        ...runs.builds.map(runLine),
      ].join('\n'),
    };
  },
});

export const getBuildLog = defineTool({
  name: 'get_build_log',
  description: 'Lee un log de una ejecución (log_id sale de inspect_pipeline), completo o por rango de líneas.',
  kind: 'read',
  domain: PIPELINES_DOMAIN,
  schema: z.object({
    build_id: numericId(),
    log_id: numericId(),
    project: z.string().trim().min(1).max(64).describe('Proyecto (sale de inspect_pipeline)'),
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional(),
  }),
  run: async (args, ctx: QaToolContext) => {
    const range = [
      args.start_line ? `startLine=${args.start_line}` : '',
      args.end_line ? `endLine=${args.end_line}` : '',
    ]
      .filter(Boolean)
      .join('&');
    const route = `${encodeURIComponent(args.project)}/_apis/build/builds/${args.build_id}/logs/${args.log_id}${range ? `?${range}` : ''}`;
    const data = (await ctx.azure.apiGet(route)) as { value?: string[] } | null;
    const lines = data?.value ?? [];
    const text = lines.join('\n');
    return {
      ok: true,
      data:
        text.length > 14_000
          ? `…[${lines.length} líneas; se muestran las últimas]\n${text.slice(-14_000)}`
          : text || 'Log vacío.',
    };
  },
});

export const getReleaseLog = defineTool({
  name: 'get_release_log',
  description:
    'Lee el log COMPLETO de una tarea de un release clásico (los ids salen de inspect_pipeline): con grep busca en todo el log (texto o regex, p. ej. "What went wrong|FAILED|tests completed|Exception") y devuelve las coincidencias con contexto; con start_line/end_line un rango; sin ambos, las líneas de error y el final.',
  kind: 'read',
  domain: PIPELINES_DOMAIN,
  schema: z.object({
    release_id: numericId(),
    environment_id: numericId(),
    phase_id: numericId(),
    task_id: numericId(),
    grep: z.string().trim().max(200).optional().describe('Texto o expresión regular a buscar en el log'),
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional(),
    project,
  }),
  run: async (args, ctx: QaToolContext) => {
    const log = await ctx.azure.releaseLog(args.release_id, {
      environmentId: args.environment_id,
      phaseId: args.phase_id,
      taskId: args.task_id,
      grep: args.grep,
      start: args.start_line,
      end: args.end_line,
      project: args.project,
    });
    const head = `Log de la tarea ${args.task_id} · ${log.totalLines} líneas${log.range ? ` · líneas ${log.range[0]}-${log.range[1]}` : ''}${args.grep ? ` · búsqueda «${args.grep}»` : ''}`;
    const parts = [head];
    if (log.text) parts.push(`\`\`\`\n${log.text}\n\`\`\``);
    if (log.tail) parts.push(`Final del log:\n\`\`\`\n${log.tail}\n\`\`\``);
    return { ok: true, data: parts.join('\n') };
  },
});

export const readRepoFile = defineTool({
  name: 'read_repo_file',
  description:
    'Lee un archivo de un repositorio de Azure Repos (p. ej. el README, el YAML del pipeline, un pom.xml o un test) en una rama o commit. Los repos de GitHub se leen con open_repo.',
  kind: 'read',
  domain: PIPELINES_DOMAIN,
  schema: z.object({
    project: z.string().trim().min(1).max(64),
    repository: z.string().trim().min(1).max(200).describe('Nombre o id del repositorio'),
    path: z.string().trim().min(1).max(500).describe('Ruta del archivo (p. ej. /azure-pipelines.yml)'),
    version: z.string().trim().max(200).optional().describe('Rama o commit (por defecto, la rama principal)'),
  }),
  run: async (args, ctx: QaToolContext) => {
    const version = args.version?.replace(/^refs\/heads\//, '');
    const isCommit = !!version && /^[0-9a-f]{40}$/i.test(version);
    const params = [
      `path=${encodeURIComponent(args.path)}`,
      'includeContent=true',
      ...(version
        ? [
            `versionDescriptor.version=${encodeURIComponent(version)}`,
            `versionDescriptor.versionType=${isCommit ? 'commit' : 'branch'}`,
          ]
        : []),
    ];
    const route = `${encodeURIComponent(args.project)}/_apis/git/repositories/${encodeURIComponent(args.repository)}/items?${params.join('&')}`;
    const data = (await ctx.azure.apiGet(route)) as { content?: string } | null;
    const content = data?.content ?? compactJson(data);
    return { ok: true, data: content.length > 14_000 ? `${content.slice(0, 14_000)}\n…[recortado]` : content };
  },
});

export const PIPELINE_TOOLS = [
  inspectPipeline,
  pipelineRuns,
  getBuildLog,
  getReleaseLog,
  readRepoFile,
] as unknown as ToolDefinition<z.ZodType, QaToolContext>[];
