/** Pipelines de compilación: últimas corridas y causa de una falla. */
import {
  DevopsError,
  azure,
  currentUserId,
  orgUrl,
  parseId,
  safeText,
  sinceDays,
  type DevopsEnv,
  type DevopsRequest,
} from './_devops';
import { logDigest, MAX_FAILED_STEPS, UNREADABLE_LOG } from './_devops-logs';

// ─── Pipelines ──────────────────────────────────────────────────────────────

interface AzureBuild {
  id: number;
  buildNumber?: string;
  status?: string;
  result?: string;
  reason?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  startTime?: string;
  finishTime?: string;
  definition?: { id?: number; name?: string; path?: string };
  repository?: { id?: string; name?: string; type?: string };
  requestedFor?: { displayName?: string };
  validationResults?: { result?: string; message?: string }[];
  _links?: { web?: { href?: string } };
}

interface TimelineRecord {
  id: string;
  parentId?: string | null;
  type?: string;
  name?: string;
  state?: string;
  result?: string | null;
  order?: number;
  errorCount?: number;
  warningCount?: number;
  issues?: { type?: string; message?: string }[] | null;
  log?: { id?: number } | null;
}

function buildSummary(b: AzureBuild) {
  return {
    id: b.id,
    number: b.buildNumber,
    status: b.status,
    result: b.result,
    reason: b.reason,
    branch: b.sourceBranch,
    commit: b.sourceVersion,
    started: b.startTime,
    finished: b.finishTime,
    pipeline: b.definition ? { id: b.definition.id, name: b.definition.name, folder: b.definition.path } : undefined,
    repository: b.repository ? { id: b.repository.id, name: b.repository.name, type: b.repository.type } : undefined,
    requestedFor: b.requestedFor?.displayName,
    url: b._links?.web?.href,
  };
}

const BUILD_RESULTS = new Set(['failed', 'succeeded', 'canceled', 'partiallySucceeded']);

export async function recentBuilds(env: DevopsEnv, project: string, query: DevopsRequest['query']) {
  const definitionId = query['definitionId'] ? parseId(query['definitionId']) : undefined;
  const branch = safeText(query['branch'], 200);
  const top = Math.min(Math.max(Number(query['top']) || 5, 1), 20);
  const result = safeText(query['result'], 30);
  if (result && !BUILD_RESULTS.has(result)) throw new DevopsError(400, 'Resultado de ejecución no válido.');
  const since = sinceDays(query['days']);
  const params = [
    `$top=${top}`,
    // Azure no deja combinar el filtro por resultado con el orden por fecha de cola.
    ...(result
      ? ['queryOrder=finishTimeDescending', 'statusFilter=completed', `resultFilter=${result}`]
      : ['queryOrder=queueTimeDescending']),
    ...(since ? [`minTime=${since}`] : []),
    ...(query['mine'] === 'true' ? [`requestedFor=${await currentUserId(env)}`] : []),
    ...(definitionId ? [`definitions=${definitionId}`] : []),
    ...(branch
      ? [`branchName=${encodeURIComponent(branch.startsWith('refs/') ? branch : `refs/heads/${branch}`)}`]
      : []),
  ];
  const data = (await azure(
    env,
    `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/builds?${params.join('&')}`,
  )) as {
    value?: AzureBuild[];
  };
  return { project, builds: (data.value ?? []).map(buildSummary) };
}

/** Ejecución con sus etapas, los pasos fallidos, sus errores y el final de sus logs. */
export async function diagnoseBuild(env: DevopsEnv, project: string, id: number) {
  const base = `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/builds/${id}`;
  const build = (await azure(env, base)) as AzureBuild;
  let records: TimelineRecord[] = [];
  try {
    records = ((await azure(env, `${base}/timeline`)) as { records?: TimelineRecord[] }).records ?? [];
  } catch {
    records = [];
  }
  const byOrder = (a: TimelineRecord, b: TimelineRecord) => (a.order ?? 0) - (b.order ?? 0);
  const stages = records
    .filter((r) => r.type === 'Stage')
    .sort(byOrder)
    .map((r) => ({ name: r.name, state: r.state, result: r.result }));
  const failed = records
    .filter((r) => r.type === 'Task' && (r.result === 'failed' || (r.errorCount ?? 0) > 0))
    .sort(byOrder)
    .slice(0, MAX_FAILED_STEPS);
  const parents = new Map(records.map((r) => [r.id, r]));
  const failedSteps = await Promise.all(
    failed.map(async (r) => ({
      name: r.name,
      job: r.parentId ? parents.get(r.parentId)?.name : undefined,
      result: r.result,
      logId: r.log?.id,
      errors: (r.issues ?? [])
        .filter((i) => i.type === 'error')
        .map((i) => (i.message || '').slice(0, 600))
        .slice(0, 10),
      ...(r.log?.id ? await buildLogDigest(env, base, r.log.id) : {}),
    })),
  );
  const warnings = records
    .flatMap((r) => (r.issues ?? []).filter((i) => i.type === 'warning').map((i) => `${r.name}: ${i.message}`))
    .slice(0, 10);
  return {
    project,
    build: buildSummary(build),
    yamlFile: await yamlFileOf(env, project, build),
    // Si el YAML no es válido la ejecución falla sin arrancar: no hay etapas ni logs, solo esto.
    validationErrors: (build.validationResults ?? [])
      .filter((v) => v.result === 'error' && v.message)
      .map((v) => v.message!.slice(0, 600))
      .slice(0, 5),
    stages,
    failedSteps,
    warnings,
  };
}

/** Archivo YAML del pipeline (para leerlo y proponer mejoras). */
async function yamlFileOf(env: DevopsEnv, project: string, build: AzureBuild): Promise<string | undefined> {
  if (!build.definition?.id) return undefined;
  try {
    const def = (await azure(
      env,
      `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/definitions/${build.definition.id}`,
    )) as { process?: { yamlFilename?: string } };
    return def.process?.yamlFilename;
  } catch {
    return undefined;
  }
}

async function buildLogDigest(
  env: DevopsEnv,
  base: string,
  logId: number,
): Promise<{ logTail: string; logHighlights?: string; logLines?: number }> {
  try {
    const data = (await azure(env, `${base}/logs/${logId}`)) as { value?: string[] };
    return logDigest((data.value ?? []).join('\n'));
  } catch {
    return { logTail: UNREADABLE_LOG };
  }
}
