/** Pipelines de release: últimas corridas, causa de una falla y log de una tarea. */
import {
  DevopsError,
  azure,
  currentUserId,
  parseId,
  safeText,
  sinceDays,
  type DevopsEnv,
  type DevopsRequest,
} from './_devops';
import { logDigest, logHighlights, logLines, MAX_FAILED_STEPS, releaseLogText, UNREADABLE_LOG } from './_devops-logs';
import { vsrmUrl } from './_devops-urls';

// ─── Releases (pipelines clásicos) ──────────────────────────────────────────

interface AzureRelease {
  id: number;
  name?: string;
  status?: string;
  reason?: string;
  createdOn?: string;
  createdBy?: { displayName?: string };
  releaseDefinition?: { id?: number; name?: string; path?: string };
  artifacts?: { alias?: string; definitionReference?: Record<string, { name?: string; id?: string }> }[];
  environments?: AzureReleaseEnvironment[];
  _links?: { web?: { href?: string } };
}

interface AzureReleaseTask {
  id: number;
  name?: string;
  status?: string;
  issues?: { issueType?: string; message?: string }[];
}

interface AzureReleaseEnvironment {
  id: number;
  name?: string;
  status?: string;
  deploySteps?: {
    attempt?: number;
    status?: string;
    releaseDeployPhases?: {
      id: number;
      name?: string;
      status?: string;
      deploymentJobs?: { job?: AzureReleaseTask; tasks?: AzureReleaseTask[] }[];
    }[];
  }[];
}

function releaseSummary(r: AzureRelease) {
  const artifact = r.artifacts?.[0]?.definitionReference;
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    reason: r.reason,
    created: r.createdOn,
    createdBy: r.createdBy?.displayName,
    pipeline: r.releaseDefinition
      ? { id: r.releaseDefinition.id, name: r.releaseDefinition.name, folder: r.releaseDefinition.path }
      : undefined,
    artifact: artifact
      ? { name: artifact['definition']?.name, version: artifact['version']?.name, branch: artifact['branch']?.name }
      : undefined,
    environments: (r.environments ?? []).map((e) => ({ name: e.name, status: e.status })),
    url: r._links?.web?.href,
  };
}

export async function recentReleases(env: DevopsEnv, project: string, query: DevopsRequest['query']) {
  const definitionId = query['definitionId'] ? parseId(query['definitionId']) : undefined;
  const top = Math.min(Math.max(Number(query['top']) || 5, 1), 20);
  const result = query['result'];
  const since = sinceDays(query['days']);
  const params = [
    // El resultado es de cada ambiente y Azure no lo filtra: se piden más y se eligen aquí.
    `$top=${result ? 50 : top}`,
    '$expand=environments',
    ...(definitionId ? [`definitionId=${definitionId}`] : []),
    ...(since ? [`minCreatedTime=${since}`] : []),
    ...(query['mine'] === 'true' ? [`createdBy=${await currentUserId(env)}`] : []),
  ];
  const data = (await azure(
    env,
    `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release/releases?${params.join('&')}`,
  )) as { value?: AzureRelease[] };
  const releases = (data.value ?? []).filter((r) => !result || releaseHas(r, result)).slice(0, top);
  return { project, releases: releases.map(releaseSummary) };
}

/** ¿El release terminó con ese resultado? Falló si falló algún ambiente; salió bien si ninguno falló. */
function releaseHas(release: AzureRelease, result: string): boolean {
  const states = (release.environments ?? []).map((e) => e.status ?? '');
  if (result === 'failed') return states.some((s) => s === 'rejected' || s === 'failed');
  if (result === 'succeeded') return states.includes('succeeded') && !states.some((s) => FAILED_RELEASE.has(s));
  return states.includes(result);
}

const FAILED_RELEASE = new Set(['failed', 'rejected', 'canceled', 'partiallySucceeded', 'skipped']);
const FAILED_TASK = new Set(['failed', 'failure', 'partiallySucceeded', 'succeededWithIssues', 'canceled']);

/**
 * Release con sus ambientes y las tareas fallidas (o con problemas) del último intento: errores,
 * las líneas de error encontradas en TODO el log y el final del log. Con environmentId, solo ese ambiente.
 */
export async function diagnoseRelease(env: DevopsEnv, project: string, id: number, environmentId?: number) {
  const base = `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release/releases/${id}`;
  const release = (await azure(env, base)) as AzureRelease;
  const failed: {
    environment: AzureReleaseEnvironment;
    phase: { id: number; name?: string };
    job?: string;
    task: AzureReleaseTask;
  }[] = [];
  const scoped = (release.environments ?? []).filter((e) => !environmentId || e.id === environmentId);
  for (const environment of scoped) {
    const attempt = [...(environment.deploySteps ?? [])].sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0))[0];
    for (const phase of attempt?.releaseDeployPhases ?? []) {
      for (const job of phase.deploymentJobs ?? []) {
        for (const task of job.tasks ?? []) {
          const errors = (task.issues ?? []).some((i) => /error/i.test(i.issueType || ''));
          if (FAILED_TASK.has(task.status || '') || errors)
            failed.push({ environment, phase, job: job.job?.name, task });
        }
      }
    }
  }
  const failedSteps = await Promise.all(
    failed.slice(0, MAX_FAILED_STEPS).map(async ({ environment, phase, job, task }) => ({
      environment: environment.name,
      environmentId: environment.id,
      phaseId: phase.id,
      taskId: task.id,
      name: task.name,
      job: job || phase.name,
      result: task.status,
      errors: (task.issues ?? [])
        .filter((i) => /error/i.test(i.issueType || ''))
        .map((i) => (i.message || '').slice(0, 600))
        .slice(0, 10),
      ...logDigest(
        await releaseLogText(
          env,
          `${base}/environments/${environment.id}/deployPhases/${phase.id}/tasks/${task.id}/logs`,
        ),
      ),
    })),
  );
  const environments = (release.environments ?? []).map((e) => ({
    id: e.id,
    name: e.name,
    status: e.status,
    failed: FAILED_RELEASE.has(e.status || ''),
  }));
  const tasks = scoped.flatMap((environment) => {
    const attempt = [...(environment.deploySteps ?? [])].sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0))[0];
    return (attempt?.releaseDeployPhases ?? []).flatMap((phase) =>
      (phase.deploymentJobs ?? []).flatMap((job) =>
        (job.tasks ?? []).map((t) => ({
          environment: environment.name,
          environmentId: environment.id,
          phaseId: phase.id,
          taskId: t.id,
          name: t.name,
          status: t.status,
        })),
      ),
    );
  });
  return {
    project,
    release: releaseSummary(release),
    environments,
    focusEnvironmentId: environmentId,
    failedSteps,
    tasks: tasks.slice(0, 40),
  };
}

/**
 * Log de una tarea de Release: con grep (texto o regex) devuelve las coincidencias con contexto;
 * con start/end un rango de líneas; sin nada, las líneas de error encontradas y el final.
 */
export async function releaseTaskLog(env: DevopsEnv, project: string, id: number, query: DevopsRequest['query']) {
  const environmentId = parseId(query['environmentId']);
  const phaseId = parseId(query['phaseId']);
  const taskId = parseId(query['taskId']);
  const url = `${vsrmUrl(env)}/${encodeURIComponent(project)}/_apis/release/releases/${id}/environments/${environmentId}/deployPhases/${phaseId}/tasks/${taskId}/logs`;
  const raw = await releaseLogText(env, url);
  // Buscar en un log que no llegó diría «Sin coincidencias», que es falso.
  if (raw === UNREADABLE_LOG) {
    throw new DevopsError(404, 'Azure no entregó el log de esa tarea: revisa los ids (salen de inspect_pipeline).');
  }
  const lines = logLines(raw);
  const grep = safeText(query['grep'], 200);
  const start = Math.max(Number(query['start']) || 0, 0);
  const end = Math.max(Number(query['end']) || 0, 0);
  if (grep) {
    let pattern: RegExp;
    try {
      pattern = new RegExp(grep, 'i');
    } catch {
      pattern = new RegExp(grep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    return { project, totalLines: lines.length, grep, text: logHighlights(lines, pattern) || 'Sin coincidencias.' };
  }
  if (start || end) {
    const from = Math.max((start || 1) - 1, 0);
    const to = Math.min(end || from + 300, from + 400, lines.length);
    return {
      project,
      totalLines: lines.length,
      range: [from + 1, to],
      text: lines
        .slice(from, to)
        .map((l, i) => `${from + i + 1}: ${l.slice(0, 400)}`)
        .join('\n')
        .slice(0, 16_000),
    };
  }
  const digest = logDigest(lines.join('\n'));
  return { project, totalLines: lines.length, text: digest.logHighlights || '', tail: digest.logTail };
}
