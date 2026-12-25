/**
 * Etapa 8 · Release de estabilización (pipeline clásico) con el build de la rama de automatización.
 *
 * La tarea «Download Build Artifacts» del ambiente tiene un build fijo (buildVersionToDownload =
 * specific). Opción B acordada: se pone el build de la rama, se crea el release y se RESTAURA de
 * inmediato el valor anterior (el release guarda su propia copia de la definición al crearse, así que
 * la restauración no lo afecta y la definición compartida queda como estaba). Luego se despliega el
 * ambiente configurado.
 *
 * Seguridad: solo la definición y el ambiente configurados; solo builds del build configurado y de una
 * rama feature/<idHU>_<Funcion>.
 */
import { AUTOMATION_BRANCH } from './_automation-validate';
import { DevopsError, azure, orgUrl, resolveProject, type DevopsEnv } from './_devops';
import type { AutomationConfig } from './_devops-automation';
import { releaseLogText, vsrmUrl } from './_devops-explore';

interface Build {
  id: number;
  buildNumber?: string;
  status?: string;
  result?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  finishTime?: string;
  definition?: { id?: number };
  _links?: { web?: { href?: string } };
}

interface WorkflowTask {
  name?: string;
  enabled?: boolean;
  inputs?: Record<string, string>;
}

interface ReleaseDefinition {
  id: number;
  revision?: number;
  artifacts?: { alias?: string; isPrimary?: boolean; definitionReference?: { definition?: { id?: string } } }[];
  environments?: {
    id: number;
    name?: string;
    variables?: Record<string, { value?: string; isSecret?: boolean }>;
    deployPhases?: { workflowTasks?: WorkflowTask[] }[];
  }[];
}

function buildSummary(b: Build) {
  return {
    id: b.id,
    number: b.buildNumber,
    status: b.status,
    result: b.result,
    branch: b.sourceBranch,
    commit: b.sourceVersion,
    finished: b.finishTime,
    url: b._links?.web?.href,
  };
}

/** Builds recientes de la rama (del build configurado). */
export async function branchBuilds(env: DevopsEnv, config: AutomationConfig, branch: string, top = 5) {
  const project = await resolveProject(env, config.project);
  const data = (await azure(
    env,
    `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/builds?definitions=${config.buildDefinitionId}&branchName=${encodeURIComponent(`refs/heads/${branch}`)}&$top=${top}&queryOrder=queueTimeDescending`,
  )) as { value?: Build[] };
  return { project, branch, builds: (data.value ?? []).map(buildSummary) };
}

/** La tarea que descarga el artefacto del build configurado con versión fija, en el ambiente configurado. */
export function downloadTaskOf(def: ReleaseDefinition, config: AutomationConfig): WorkflowTask {
  const environment = (def.environments ?? []).find((e) => e.id === config.environmentId);
  if (!environment)
    throw new DevopsError(
      400,
      `El release ${config.releaseDefinitionId} no tiene el ambiente ${config.environmentId}.`,
    );
  const task = (environment.deployPhases ?? [])
    .flatMap((p) => p.workflowTasks ?? [])
    .find(
      (t) =>
        t.enabled !== false &&
        t.inputs?.['definition'] === String(config.buildDefinitionId) &&
        t.inputs?.['buildVersionToDownload'] === 'specific',
    );
  if (!task?.inputs)
    throw new DevopsError(400, 'No encontré la tarea «Download Build Artifacts» con build fijo en el ambiente.');
  return task;
}

const FINISHED_OK = new Set(['succeeded', 'partiallySucceeded']);
const TAG = /^@[A-Za-z][A-Za-z0-9_]{2,80}$/;
/** La JVM de las pruebas lee esta variable de entorno; Azure expone así las variables del ambiente. */
const JVM_OPTIONS_VAR = 'JAVA_TOOL_OPTIONS';

/** Etiqueta de Cucumber válida (una sola, p. ej. @HU7952558) o undefined. */
export function cleanTag(raw: unknown): string | undefined {
  const tag = typeof raw === 'string' ? raw.trim() : '';
  if (!tag) return undefined;
  if (!TAG.test(tag)) throw new DevopsError(400, `Etiqueta no válida: ${tag} (una sola, p. ej. @HU7952558).`);
  return tag;
}

interface QuickRunSnapshot {
  previous?: { value?: string; isSecret?: boolean };
}

function environmentOf(def: ReleaseDefinition, config: AutomationConfig) {
  const environment = (def.environments ?? []).find((e) => e.id === config.environmentId);
  if (!environment) throw new DevopsError(400, `El release no tiene el ambiente ${config.environmentId}.`);
  return environment;
}

/**
 * Corrida rápida: solo corren los escenarios con la etiqueta. Gradle --tests no sirve con runners
 * @Suite de Cucumber (no encuentra pruebas), así que se pasa cucumber.filter.tags a la JVM de las
 * pruebas con JAVA_TOOL_OPTIONS como variable del ambiente. No se apaga ninguna tarea: el control del
 * banco cancela los releases sin los reportes. Devuelve lo necesario para restaurar la definición.
 */
export function applyQuickRun(def: ReleaseDefinition, config: AutomationConfig, tag: string): QuickRunSnapshot {
  const environment = environmentOf(def, config);
  const variables = (environment.variables ??= {});
  const previous = variables[JVM_OPTIONS_VAR];
  if (previous?.value) throw new DevopsError(409, `El ambiente ya define ${JVM_OPTIONS_VAR}; no la piso.`);
  variables[JVM_OPTIONS_VAR] = { value: `-Dcucumber.filter.tags=${tag}` };
  return { previous };
}

/** Deja las variables del ambiente como estaban antes de la corrida rápida. */
export function restoreQuickRun(def: ReleaseDefinition, config: AutomationConfig, snapshot: QuickRunSnapshot): void {
  const variables = (environmentOf(def, config).variables ??= {});
  if (snapshot.previous) variables[JVM_OPTIONS_VAR] = snapshot.previous;
  else delete variables[JVM_OPTIONS_VAR];
}

/**
 * Lanza la estabilización con el build de la rama: fija el build, crea el release, restaura la
 * definición y despliega el ambiente.
 */
export async function runStabilization(
  env: DevopsEnv,
  config: AutomationConfig,
  branch: string,
  requestedBuildId?: number,
  tag?: string,
) {
  if (!AUTOMATION_BRANCH.test(branch)) throw new DevopsError(400, 'Rama de automatización no válida.');
  const project = await resolveProject(env, config.project);
  const { builds } = await branchBuilds(env, config, branch, 10);
  const build = requestedBuildId ? builds.find((b) => b.id === requestedBuildId) : builds[0];
  if (!build) throw new DevopsError(404, `No hay builds del pipeline ${config.buildDefinitionId} para ${branch}.`);
  if (build.status !== 'completed' || !FINISHED_OK.has(build.result || '')) {
    throw new DevopsError(
      409,
      `El build ${build.number} de la rama está ${build.status}/${build.result || 'en curso'}; espera a que compile bien.`,
    );
  }

  const base = `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release`;
  const defUrl = `${base}/definitions/${config.releaseDefinitionId}`;
  const def = (await azure(env, defUrl)) as ReleaseDefinition;
  const task = downloadTaskOf(def, config);
  const previousBuildId = task.inputs!['buildId'];
  task.inputs!['buildId'] = String(build.id);
  const quick = tag ? applyQuickRun(def, config, tag) : null;
  await azure(env, defUrl.replace(/\/\d+$/, ''), 'PUT', def);

  let release: {
    id: number;
    name?: string;
    environments?: { id: number; definitionEnvironmentId?: number }[];
    _links?: { web?: { href?: string } };
  };
  let restored = false;
  try {
    const artifact = (def.artifacts ?? []).find((a) => a.isPrimary) ?? def.artifacts?.[0];
    release = (await azure(env, `${base}/releases`, 'POST', {
      definitionId: config.releaseDefinitionId,
      description: `${quick ? `Corrida rápida (${tag})` : 'Estabilización'} de ${branch} (build ${build.number}) · Agente de QA`,
      isDraft: false,
      artifacts: artifact?.alias
        ? [{ alias: artifact.alias, instanceReference: { id: String(build.id), name: build.number } }]
        : [],
    })) as typeof release;
  } finally {
    // Restaurar SIEMPRE el build anterior en la definición compartida (con la revisión vigente).
    try {
      const fresh = (await azure(env, defUrl)) as ReleaseDefinition;
      downloadTaskOf(fresh, config).inputs!['buildId'] = previousBuildId;
      if (quick) restoreQuickRun(fresh, config, quick);
      await azure(env, defUrl.replace(/\/\d+$/, ''), 'PUT', fresh);
      restored = true;
    } catch {
      restored = false;
    }
  }

  const environment = (release.environments ?? []).find((e) => e.definitionEnvironmentId === config.environmentId);
  if (!environment) throw new DevopsError(502, 'El release se creó pero no trae el ambiente a desplegar.');
  await azure(env, `${base}/releases/${release.id}/environments/${environment.id}`, 'PATCH', {
    status: 'inProgress',
    comment: `Estabilización de ${branch} · Agente de QA`,
  });
  return {
    project,
    releaseId: release.id,
    releaseName: release.name,
    environmentId: config.environmentId,
    releaseEnvironmentId: environment.id,
    build: { id: build.id, number: build.number, commit: build.commit },
    previousBuildId,
    onlyTag: tag,
    definitionRestored: restored,
    url: release._links?.web?.href,
  };
}

// ─── Resultado: pruebas fallidas y comparación con la corrida anterior ──────

/** Pruebas fallidas en un log de Gradle (JUnit Platform): "Clase > Escenario FAILED". */
export function failedTestsIn(log: string): { failed: string[]; total?: number; failedCount?: number } {
  const failed = new Set<string>();
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '').trim();
    const m = /^(.+?\S)\s+>\s+(.+?)\s+FAILED$/.exec(line);
    if (m && !/^Task\b|^> Task/.test(line) && !line.startsWith('>')) failed.add(`${m[1]} > ${m[2]}`);
  }
  const summary = /(\d+)\s+tests?\s+completed,\s+(\d+)\s+failed/.exec(log);
  return {
    failed: [...failed],
    total: summary ? Number(summary[1]) : undefined,
    failedCount: summary ? Number(summary[2]) : failed.size,
  };
}

/** Clasifica los fallos de la rama frente a la corrida anterior: nuevos (impacto) vs ya fallaban. */
export function compareFailures(branch: string[], previous: string[]) {
  const before = new Set(previous);
  return {
    newFailures: branch.filter((t) => !before.has(t)),
    alreadyFailing: branch.filter((t) => before.has(t)),
    fixed: previous.filter((t) => !branch.includes(t)),
  };
}

interface ReleaseRun {
  id: number;
  name?: string;
  description?: string;
  createdOn?: string;
  environments?: {
    id: number;
    definitionEnvironmentId?: number;
    status?: string;
    deploySteps?: {
      attempt?: number;
      releaseDeployPhases?: {
        id: number;
        deploymentJobs?: { tasks?: { id: number; name?: string; status?: string }[] }[];
      }[];
    }[];
  }[];
  _links?: { web?: { href?: string } };
}

const DONE = new Set(['succeeded', 'partiallySucceeded', 'rejected', 'canceled']);

async function gradleFailures(env: DevopsEnv, base: string, release: ReleaseRun, config: AutomationConfig) {
  const environment = (release.environments ?? []).find((e) => e.definitionEnvironmentId === config.environmentId);
  if (!environment) return undefined;
  const attempt = [...(environment.deploySteps ?? [])].sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0))[0];
  for (const phase of attempt?.releaseDeployPhases ?? []) {
    for (const job of phase.deploymentJobs ?? []) {
      const task = (job.tasks ?? []).find((t) => /gradle/i.test(t.name || ''));
      if (task) {
        const log = await releaseLogText(
          env,
          `${base}/releases/${release.id}/environments/${environment.id}/deployPhases/${phase.id}/tasks/${task.id}/logs`,
        );
        return { status: environment.status, task: task.name, taskStatus: task.status, ...failedTestsIn(log) };
      }
    }
  }
  return { status: environment.status, failed: [] as string[] };
}

/** Últimos releases de la definición de estabilización, del más nuevo al más antiguo. */
async function recentReleases(env: DevopsEnv, base: string, config: AutomationConfig): Promise<ReleaseRun[]> {
  const url = `${base}/releases?definitionId=${config.releaseDefinitionId}&$top=15&$expand=environments`;
  const list = (await azure(env, url)) as { value?: ReleaseRun[] };
  return [...(list.value ?? [])].sort((a, b) => b.id - a.id);
}

const stageStatus = (release: ReleaseRun, config: AutomationConfig) =>
  (release.environments ?? []).find((e) => e.definitionEnvironmentId === config.environmentId)?.status || '';

/**
 * Estado de la estabilización y, si terminó, sus pruebas fallidas frente a la corrida anterior.
 * Sin `requestedId`, la corrida más reciente que se lanzó en ese ambiente.
 */
export async function stabilizationResult(env: DevopsEnv, config: AutomationConfig, requestedId?: number) {
  const project = await resolveProject(env, config.project);
  const base = `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release`;
  const launched = (await recentReleases(env, base, config)).filter(
    (r) => !['', 'notStarted', 'undefined'].includes(stageStatus(r, config)),
  );
  const releaseId = requestedId ?? launched[0]?.id;
  if (!releaseId) throw new DevopsError(404, 'No hay corridas recientes en el ambiente de estabilización.');
  const release = (await azure(env, `${base}/releases/${releaseId}`)) as ReleaseRun;
  const current = await gradleFailures(env, base, release, config);
  if (!current) throw new DevopsError(400, `El release ${releaseId} no es del ambiente de estabilización.`);
  const result = {
    project,
    releaseId,
    releaseName: release.name,
    description: release.description,
    url: release._links?.web?.href,
    status: current.status,
    finished: DONE.has(current.status || ''),
    current,
    // Para revisar las anteriores por su id real, sin adivinarlo.
    recent: launched.slice(0, 8).map((r) => ({
      releaseId: r.id,
      releaseName: r.name,
      status: stageStatus(r, config),
      createdOn: r.createdOn,
      description: r.description,
    })),
  };
  if (!result.finished) return result;
  // Corrida anterior terminada del mismo ambiente, para separar impacto nuevo de lo que ya fallaba.
  const previousRef = launched.find((r) => r.id < releaseId && DONE.has(stageStatus(r, config)));
  if (!previousRef) return { ...result, previous: undefined, comparison: undefined };
  const previousRelease = (await azure(env, `${base}/releases/${previousRef.id}`)) as ReleaseRun;
  const previous = await gradleFailures(env, base, previousRelease, config);
  return {
    ...result,
    previous: previous ? { releaseId: previousRef.id, releaseName: previousRef.name, ...previous } : undefined,
    comparison: previous ? compareFailures(current.failed, previous.failed) : undefined,
  };
}
