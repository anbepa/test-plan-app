import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type {
  QaAutomationIndex,
  QaAutomationValidation,
  QaStabilizationResult,
  QaStabilizationTests,
  QaToolContext,
} from '../qa-agent.models';
import { localDate } from '../local-date';
import { numericId } from './azure.tools';

/**
 * Dominio `automatizacion` (Etapa 8): automatizar una HU en el repositorio de pruebas (Serenity BDD +
 * Screenplay + Cucumber) siguiendo sus convenciones, validar antes de subir, crear la rama
 * feature/<HU>_<Funcion>, hacer el commit, lanzar el release de estabilización y revisar el resultado.
 * Lo que escribe (rama, commit, PR, release) pide aprobación y una segunda confirmación.
 */
export const AUTOMATION_DOMAIN = 'automatizacion';

const BRANCH = /^feature\/\d{5,10}_[A-Z][A-Za-z0-9]{2,60}$/;
const branch = z
  .string()
  .trim()
  .transform((v) => v.replace(/^refs\/heads\//, ''))
  .refine((v) => BRANCH.test(v), { message: 'La rama debe ser feature/<idHU>_<FuncionCamelCase>.' });
const ref = z.string().trim().max(200).optional().describe('Rama o commit (por defecto, la rama base del repo)');
const file = z.object({
  path: z.string().trim().min(3).max(400).describe('Ruta desde la raíz del repo o desde el proyecto (src/...)'),
  content: z.string().max(200_000).describe('Contenido COMPLETO del archivo'),
});

const MAX_CHARS = 14_000;
const draftFlag = z
  .boolean()
  .optional()
  .describe('true: parte del borrador guardado y reemplaza/agrega solo los files enviados');
const removePaths = z.array(z.string().max(400)).max(25).optional().describe('Archivos a quitar del borrador');
const NO_FILES = 'No hay archivos: envía files o valida primero (el borrador se guarda al validar).';

export function describeIndex(index: QaAutomationIndex): string {
  const byKind = new Map<string, string[]>();
  for (const c of index.classes) byKind.set(c.kind, [...(byKind.get(c.kind) ?? []), c.name]);
  const short = (path: string) => path.replace(`${index.root}/`, '');
  const lines = [
    `# Repositorio de automatización ${index.repo} · rama ${index.ref}`,
    `Proyecto: ${index.root} (${index.files.length} archivos)`,
    '\n## Features (no se modifican; las nuevas van en archivos nuevos)',
    ...index.features.map(
      (f) =>
        `- ${short(f.file)} ${f.tags.join(' ')} «${f.name}» · ${f.scenarios.length} escenario(s): ${f.scenarios
          .slice(0, 6)
          .map((s) => `${s.tags.join(' ')} ${s.name}`.trim())
          .join(' | ')}`,
    ),
    '\n## Pasos existentes (reutilízalos tal cual; un paso duplicado rompe Cucumber)',
    ...index.steps.map((s) => `- @${s.keyword}("${s.expression}") → ${s.file.split('/').pop()}#${s.method ?? ''}`),
    '\n## Clases Screenplay por paquete',
    ...[...byKind.entries()].map(([kind, names]) => `- ${kind}: ${names.join(', ')}`),
    '\n## Runners (uno por feature)',
    ...index.runners.map((r) => `- ${r.file.split('/').pop()} → ${r.resource}`),
  ];
  return lines.join('\n');
}

export function describeValidation(v: QaAutomationValidation): string {
  const s = v.summary;
  return [
    v.ok ? '✅ La automatización pasa la validación previa.' : '❌ La automatización NO pasa la validación previa.',
    `Archivos ${s.files} · features ${s.features} · escenarios ${s.scenarios} · pasos ${s.steps} · step definitions nuevos ${s.newStepDefinitions} · comparado contra ${v.base}`,
    v.errors.length ? `\nErrores (corrígelos antes de subir):\n- ${v.errors.join('\n- ')}` : '',
    v.warnings.length ? `\nAdvertencias:\n- ${v.warnings.join('\n- ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Gradle solo imprime el total cuando algo falla: sin total y sin éxito, las pruebas no corrieron. */
function ranTests(run: QaStabilizationTests | undefined): boolean {
  if (!run) return false;
  return run.total !== undefined || run.failed.length > 0 || (run.taskStatus ?? run.status) === 'succeeded';
}

const testCount = (run: QaStabilizationTests) =>
  run.total === undefined
    ? 'Pruebas: ninguna falló'
    : `Pruebas: ${run.total} ejecutadas, ${run.failedCount ?? run.failed.length} fallidas`;

export function describeStabilization(r: QaStabilizationResult): string {
  const lines = [
    `# Estabilización · release ${r.releaseName || r.releaseId} · ${r.status || '?'}${r.url ? ` · ${r.url}` : ''}`,
    r.description || '',
  ];
  if (!r.finished) {
    lines.push('\nTodavía no termina. Vuelve a consultar en unos minutos (el build y la suite completa tardan).');
    return lines.filter(Boolean).join('\n');
  }
  const c = r.current;
  const task = `tarea ${c.task || 'gradle'}: ${c.taskStatus ?? c.status ?? '?'}`;
  const previousName = r.previous?.releaseName || r.previous?.releaseId;
  if (!ranTests(c)) {
    lines.push(
      `\n⚠ Esta corrida no llegó a ejecutar pruebas (${task}): no dice si algo pasa o falla. Busca la causa en el log (compilación, filtro sin pruebas, conexión o cancelación).`,
    );
  } else if (!r.comparison || !ranTests(r.previous)) {
    lines.push(
      `\n${testCount(c)} (${task})`,
      r.previous ? `La corrida anterior (${previousName}) no llegó a ejecutar pruebas: no sirve para comparar.` : '',
      c.failed.length ? `Fallidas:\n- ${c.failed.join('\n- ')}` : '',
    );
  } else {
    const cmp = r.comparison;
    lines.push(
      `\n${testCount(c)} (${task})`,
      `\n## Frente a la corrida anterior (${previousName})`,
      cmp.newFailures.length
        ? `⚠ Fallos NUEVOS: no fallaban en la anterior (pasaban o ni se ejecutaban en ella). Revisar si es la automatización nueva o un impacto:\n- ${cmp.newFailures.join('\n- ')}`
        : '✅ Sin fallos nuevos: no se impactó lo que ya funcionaba.',
      cmp.alreadyFailing.length
        ? `Ya fallaban antes (no son de este cambio):\n- ${cmp.alreadyFailing.join('\n- ')}`
        : '',
      cmp.fixed.length ? `Fallaban antes y ahora pasan:\n- ${cmp.fixed.join('\n- ')}` : '',
    );
  }
  if (r.recent?.length) {
    lines.push(
      '\n## Corridas recientes (usa release_id para ver otra)',
      ...r.recent.map(
        (x) =>
          `- ${x.releaseId} ${x.releaseName ?? ''} · ${localDate(x.createdOn)} · ${x.status} · ${x.description ?? ''}`,
      ),
    );
  }
  lines.push(
    '\nPara ver la causa de un fallo usa inspect_pipeline con el release y get_release_log con grep del escenario.',
  );
  return lines.filter(Boolean).join('\n');
}

function excerpt(content: string, maxLines = 80): string {
  const lines = content.split('\n');
  return lines.length > maxLines
    ? `${lines.slice(0, maxLines).join('\n')}\n…(${lines.length - maxLines} líneas más)`
    : content;
}

// ─── Lectura ────────────────────────────────────────────────────────────────

export const automationOverview = defineTool({
  name: 'automation_overview',
  description:
    'Mapa del repositorio de automatización (Serenity BDD + Screenplay + Cucumber): features con sus etiquetas, pasos existentes con su step definition, clases por paquete (tasks, questions, interactions, abilities, utils, models) y runners. Úsalo SIEMPRE antes de automatizar para reutilizar pasos y clases.',
  kind: 'read',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({ ref }),
  run: async (args, ctx: QaToolContext) => ({
    ok: true,
    data: describeIndex(await ctx.automation.automationIndex(args.ref)),
  }),
});

export const listAutomationFiles = defineTool({
  name: 'list_automation_files',
  description:
    'Lista archivos y carpetas del repositorio de automatización (una carpeta o, con recursive, todo debajo).',
  kind: 'read',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    dir: z.string().trim().max(400).optional().describe('Carpeta (por defecto, la raíz del proyecto)'),
    ref,
    recursive: z.boolean().optional(),
  }),
  run: async (args, ctx: QaToolContext) => {
    const t = await ctx.automation.automationTree(args.dir, args.ref, args.recursive);
    return {
      ok: true,
      data: [`${t.path} @ ${t.ref}`, ...t.dirs.map((d) => `📁 ${d}`), ...t.files.map((f) => `- ${f}`)].join('\n'),
    };
  },
});

export const readAutomationFile = defineTool({
  name: 'read_automation_file',
  description:
    'Lee un archivo del repositorio de automatización (README, .feature, step definitions, tasks, questions, SQL de datos, build.gradle…), con números de línea.',
  kind: 'read',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    file: z.string().trim().min(3).max(400).describe('Ruta del archivo'),
    ref,
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional(),
  }),
  run: async (args, ctx: QaToolContext) => {
    const f = await ctx.automation.automationFile(args.file, args.ref);
    const lines = f.content.split('\n');
    const from = Math.max((args.start_line ?? 1) - 1, 0);
    const to = Math.min(args.end_line ?? lines.length, lines.length);
    const text = lines
      .slice(from, to)
      .map((l, i) => `${from + i + 1}: ${l}`)
      .join('\n');
    return {
      ok: true,
      data: `${f.path} @ ${f.ref} · ${f.lines} líneas\n${text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n…[recortado: pide un rango con start_line/end_line]` : text}`,
    };
  },
});

export const validateAutomationTool = defineTool({
  name: 'validate_automation',
  description:
    'Validación previa (sin pipeline) de los archivos NUEVOS de una automatización contra la rama base: Gherkin válido, cada paso con exactamente un step definition, sintaxis Java, package/clase, imports existentes, runner por feature, etiquetas propias, hooks con etiqueta, sin Thread.sleep, sin modificar archivos existentes. Corre esto y corrige hasta que pase ANTES de pedir el commit.',
  kind: 'read',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    hu_id: numericId().describe('Id de la HU que se automatiza'),
    files: z.array(file).max(25).optional().describe('Archivos completos; con from_draft, solo los que cambian'),
    from_draft: draftFlag,
    remove_paths: removePaths,
  }),
  run: async (args, ctx: QaToolContext) => {
    if (!args.files?.length) return { ok: false, error: NO_FILES };
    return {
      ok: true,
      data: describeValidation(await ctx.automation.validateAutomation(args.files, args.hu_id)),
    };
  },
});

export const automationBuildStatus = defineTool({
  name: 'automation_build_status',
  description:
    'Builds (compilación) de la rama de automatización en el pipeline de build: se disparan solos con cada commit. Sirve para saber si compiló antes de lanzar la estabilización. Con hu_id encuentra la rama de la HU si no sabes su nombre.',
  kind: 'read',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    branch: branch.optional(),
    hu_id: numericId().optional().describe('HU de la rama, cuando no conoces el nombre completo'),
  }),
  run: async (args, ctx: QaToolContext) => {
    if (!args.branch && !args.hu_id) return { ok: false, error: 'Indica branch o hu_id.' };
    const r = await ctx.automation.automationBuilds(args.branch ? { branch: args.branch } : { huId: args.hu_id });
    const others = r.otherBranches?.length ? `\nOtras ramas de la HU: ${r.otherBranches.join(', ')}.` : '';
    if (!r.builds.length)
      return {
        ok: true,
        data: `Aún no hay builds de ${r.branch} (puede tardar 1-2 minutos en aparecer después del commit).${others}`,
      };
    return {
      ok: true,
      data: [
        `Builds de ${r.branch}`,
        '| Id | Número | Estado | Resultado | Commit | Fin |',
        '|---|---|---|---|---|---|',
        ...r.builds.map(
          (b) =>
            `| ${b.id} | ${b.number || ''} | ${b.status || ''} | ${b.result || ''} | ${(b.commit || '').slice(0, 8)} | ${b.finished || ''} |`,
        ),
        '\nSi el resultado es failed, revisa el error con inspect_pipeline (build_id) antes de corregir.' + others,
      ].join('\n'),
    };
  },
});

export const stabilizationStatus = defineTool({
  name: 'stabilization_status',
  description:
    'Estado y resultado del release de estabilización: si terminó, las pruebas fallidas y la comparación con la corrida anterior (fallos nuevos = impacto o automatización nueva; los que ya fallaban no son de este cambio). Sin release_id da la última corrida de estabilización.',
  kind: 'read',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    release_id: numericId().optional().describe('Id del release; omítelo para la última estabilización'),
  }),
  run: async (args, ctx: QaToolContext) => ({
    ok: true,
    data: describeStabilization(await ctx.automation.stabilizationResult(args.release_id)),
  }),
});

// ─── Escritura (aprobación + doble confirmación) ────────────────────────────

export const createAutomationBranch = defineTool({
  name: 'create_automation_branch',
  description:
    'Crea en el repositorio de automatización la rama feature/<idHU>_<FuncionCamelCase> desde la rama base (si ya existe, la reutiliza). Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    hu_id: numericId().describe('Id de la HU'),
    function: z
      .string()
      .trim()
      .min(3)
      .max(80)
      .describe('Qué automatiza, en pocas palabras (p. ej. "validación carga masiva")'),
  }),
  argLabels: { hu_id: 'HU', function: 'Función' },
  title: (args) => `Crear la rama de automatización de la HU ${args.hu_id}`,
  run: async (args, ctx: QaToolContext) => {
    const r = await ctx.automation.createAutomationBranch(args.hu_id, args.function);
    return {
      ok: true,
      data: `${r.created ? 'Rama creada' : 'La rama ya existía'}: ${r.branch} (desde ${r.base}).${r.url ? ` ${r.url}` : ''}`,
    };
  },
});

export const commitAutomation = defineTool({
  name: 'commit_automation',
  description:
    'Sube en UN commit los archivos NUEVOS de la automatización a la rama feature/<HU>_<Funcion>. El servidor vuelve a validar y no sube nada si falla. Después el build compila solo: revisa automation_build_status. Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    branch,
    hu_id: numericId().optional(),
    message: z.string().trim().min(5).max(300).describe('Mensaje del commit'),
    files: z.array(file).max(25).optional().describe('Sin files sube el borrador validado de la conversación'),
    from_draft: draftFlag,
    remove_paths: removePaths,
  }),
  argLabels: { branch: 'Rama', hu_id: 'HU', message: 'Mensaje', files: 'Archivos' },
  hiddenArgs: ['files'],
  title: (args) =>
    `Commit de la automatización en ${args.branch} (${args.files?.length ?? 0} archivo${args.files?.length === 1 ? '' : 's'})`,
  preview: async (args, ctx: QaToolContext) => {
    if (!args.files?.length) return [{ label: 'Archivos', value: NO_FILES }];
    let validation = '';
    try {
      validation = describeValidation(await ctx.automation.validateAutomation(args.files, args.hu_id));
    } catch (error: unknown) {
      validation = `No se pudo validar: ${error instanceof Error ? error.message : String(error)}`;
    }
    return [
      { label: 'Validación previa', value: validation },
      {
        label: 'Archivos nuevos',
        value: args.files.map((f) => `+ ${f.path} (${f.content.split('\n').length} líneas)`).join('\n'),
      },
      ...args.files.map((f) => ({ label: `Contenido de ${f.path.split('/').pop()}`, value: excerpt(f.content) })),
    ];
  },
  run: async (args, ctx: QaToolContext) => {
    if (!args.files?.length) return { ok: false, error: NO_FILES };
    const r = await ctx.automation.commitAutomation({
      branch: args.branch,
      message: args.message,
      files: args.files,
      huId: args.hu_id,
    });
    return {
      ok: true,
      data: `Commit ${r.commit.slice(0, 8)} en ${r.branch} con ${r.files.length} archivo(s).${r.url ? ` ${r.url}` : ''}${r.warnings?.length ? `\nAdvertencias: ${r.warnings.join(' · ')}` : ''}\nEl build de la rama arranca solo; revisa automation_build_status en 1-2 minutos.`,
    };
  },
});

export const createAutomationPullRequest = defineTool({
  name: 'create_automation_pull_request',
  description:
    'Abre un pull request EN BORRADOR de la rama de automatización hacia la rama base, para revisión del equipo. Nunca hace merge. Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    branch,
    title: z.string().trim().min(5).max(200),
    description: z
      .string()
      .trim()
      .max(6000)
      .optional()
      .describe('Qué automatiza, escenarios, datos de prueba y resultado de la estabilización'),
  }),
  argLabels: { branch: 'Rama', title: 'Título', description: 'Descripción' },
  title: (args) => `Abrir PR en borrador de ${args.branch}`,
  run: async (args, ctx: QaToolContext) => {
    const r = await ctx.automation.automationPullRequest(args);
    return { ok: true, data: `PR #${r.number} en borrador hacia ${r.base}.${r.url ? ` ${r.url}` : ''}` };
  },
});

export const runStabilizationTool = defineTool({
  name: 'run_stabilization',
  description:
    'Lanza el release de estabilización con el build de la rama: fija ese build en «Download Build Artifacts», crea el release, RESTAURA enseguida la definición y despliega el ambiente. Sin only_tag corre la suite completa (regresión, lenta). Con only_tag (la etiqueta de la HU, p. ej. @HU7952558) corre SOLO esos escenarios (corrida rápida para probar y corregir una automatización nueva); úsala mientras se corrige y deja la suite completa para el final. Solo si el build de la rama terminó bien; si quedó parcial (partiallySucceeded), avísalo y lánzala solo si el usuario lo acepta o ya lo sabe. Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({
    branch,
    build_id: numericId().optional().describe('Build específico de la rama (por defecto, el último)'),
    only_tag: z
      .string()
      .trim()
      .regex(/^@[A-Za-z][A-Za-z0-9_]{2,80}$/)
      .optional()
      .describe('Una etiqueta de Cucumber (p. ej. "@HU7952558"): solo corren esos escenarios; vacío = suite completa'),
  }),
  argLabels: { branch: 'Rama', build_id: 'Build', only_tag: 'Solo etiqueta' },
  title: (args) =>
    args.only_tag
      ? `Corrida rápida (${args.only_tag}) con el build de ${args.branch}`
      : `Lanzar la estabilización con el build de ${args.branch}`,
  preview: async (args, ctx: QaToolContext) => {
    try {
      const { builds } = await ctx.automation.automationBuilds({ branch: args.branch });
      const b = args.build_id ? builds.find((x) => x.id === args.build_id) : builds[0];
      return [
        {
          label: 'Build a probar',
          value: b ? `${b.number} (${b.id}) · ${b.status}/${b.result || 'en curso'}` : 'No hay builds de la rama',
        },
        {
          label: 'Qué hace',
          value: args.only_tag
            ? `Pone ese build en «Download Build Artifacts» y, solo para este release, corre únicamente los escenarios ${args.only_tag} (los reportes siguen activos); crea el release, restaura la definición y despliega.`
            : 'Pone ese build en «Download Build Artifacts» del ambiente de estabilización, crea el release, restaura el build anterior en la definición y despliega. La suite completa corre contra el ambiente.',
        },
      ];
    } catch {
      return [];
    }
  },
  run: async (args, ctx: QaToolContext) => {
    const r = await ctx.automation.runStabilization(args.branch, args.build_id, args.only_tag);
    const quick = r.onlyTag ? `\nCorrida rápida: solo los escenarios ${r.onlyTag}.` : '';
    return {
      ok: true,
      data: `${r.onlyTag ? 'Corrida rápida lanzada' : 'Estabilización lanzada'}: release ${r.releaseName || r.releaseId} (id ${r.releaseId}) con el build ${r.build.number}.${r.url ? ` ${r.url}` : ''}\nDefinición restaurada (build ${r.previousBuildId}${r.onlyTag ? ', variables' : ''}): ${r.definitionRestored ? 'sí' : 'NO (avisa al usuario)'}.${quick}\nConsulta el avance con stabilization_status (release_id ${r.releaseId}).`,
    };
  },
});

/** Lo ejecuta el grafo (lee el borrador del estado de la conversación). */
export const getAutomationDraft = defineTool({
  name: 'get_automation_draft',
  description:
    'Devuelve el borrador de automatización guardado en esta conversación (archivos completos de la última validación y sus errores). Úsalo antes de corregir en vez de reescribir de memoria.',
  kind: 'read',
  domain: AUTOMATION_DOMAIN,
  schema: z.object({ path: z.string().trim().max(400).optional().describe('Un solo archivo del borrador') }),
  run: async () => ({ ok: true, data: '' }),
});

export const AUTOMATION_TOOLS = [
  getAutomationDraft,
  automationOverview,
  listAutomationFiles,
  readAutomationFile,
  validateAutomationTool,
  automationBuildStatus,
  stabilizationStatus,
  createAutomationBranch,
  commitAutomation,
  createAutomationPullRequest,
  runStabilizationTool,
] as unknown as ToolDefinition<z.ZodType, QaToolContext>[];
