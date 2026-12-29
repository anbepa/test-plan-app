/**
 * Etapa 8 · Automatización (Serenity BDD + Screenplay) para el Agente de QA.
 *
 * Lectura del repositorio de automatización (GitHub) a través de la conexión de servicio que ya usa
 * el build de Azure DevOps (sourceProviders): solo GET, solo el repositorio configurado.
 *
 * Seguridad:
 * - El repositorio, el build y el release de estabilización salen de la configuración, no del agente.
 * - Las rutas se validan (sin "..", sin rutas absolutas) y se leen solo dentro del repositorio.
 */
import {
  AUTOMATION_BRANCH,
  automationBranchName,
  javaExtends,
  javaMembers,
  validateAutomation,
  type AutomationFile,
} from './_automation-validate';
import {
  automationBranchesOf,
  commitAutomationFiles,
  createAutomationBranch,
  createAutomationPullRequest,
  githubStatus,
  validAutomationBranch,
  type GithubEnv,
} from './_automation-github';
import { branchBuilds, cleanTag, runStabilization, stabilizationResult } from './_automation-release';
import {
  DevopsError,
  azure,
  orgUrl,
  parseId,
  resolveProject,
  safeText,
  type DevopsEnv,
  type DevopsRequest,
} from './_devops';

export const NOT_AUTOMATION = Symbol('not-automation');

export interface AutomationConfig {
  project: string;
  repo: string;
  baseBranch: string;
  root: string;
  buildDefinitionId: number;
  releaseDefinitionId: number;
  environmentId: number;
}

const num = (raw: string | undefined, fallback: number) => (raw && /^\d{1,10}$/.test(raw) ? Number(raw) : fallback);

/** Configuración del repositorio y de los pipelines de estabilización (variables de entorno con valores por defecto). */
export function automationConfig(
  source: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } })
    .process?.env ?? {},
): AutomationConfig {
  return {
    project: source['AUTOMATION_PROJECT'] || 'Vicepresidencia Servicios de Tecnología',
    repo: source['AUTOMATION_REPO'] || 'cib-bancolombia/NU0139001_SAF_MR_Test',
    baseBranch: source['AUTOMATION_BASE_BRANCH'] || 'trunk',
    root: (source['AUTOMATION_ROOT'] || 'ms_maintenance_test/SAF_ms_maintenance').replace(/^\/+|\/+$/g, ''),
    buildDefinitionId: num(source['AUTOMATION_BUILD_DEFINITION'], 17843),
    releaseDefinitionId: num(source['AUTOMATION_RELEASE_DEFINITION'], 16731),
    environmentId: num(source['AUTOMATION_RELEASE_ENVIRONMENT'], 107849),
  };
}

const MAX_FILE_CHARS = 300_000;
const MAX_TREE_ENTRIES = 600;
const SKIP_DIRS = /\/(gradle|postman|build|target|\.gradle|\.idea|node_modules)$/;
const SAFE_PATH = /^[\p{L}\p{N}_ .()#\-/]{1,400}$/u;
const SAFE_REF = /^[A-Za-z0-9._\-/]{1,200}$/;

export function validRepoPath(raw: string | undefined, config: AutomationConfig): string {
  const given = (raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  // Rutas cortas (src/..., README.md) son relativas al proyecto de automatización, no a la raíz del repo.
  const top = config.root.split('/')[0];
  const path = !given ? config.root : given === top || given.startsWith(`${top}/`) ? given : `${config.root}/${given}`;
  if (!SAFE_PATH.test(path) || path.split('/').some((s) => s === '..' || s === '.' || !s)) {
    throw new DevopsError(400, 'Ruta del repositorio no válida.');
  }
  return path;
}

export function validRef(raw: string | undefined, config: AutomationConfig): string {
  const ref = (raw ?? '').trim().replace(/^refs\/heads\//, '') || config.baseBranch;
  if (!SAFE_REF.test(ref) || ref.includes('..')) throw new DevopsError(400, 'Rama o commit no válido.');
  return ref;
}

export async function routeAutomation(req: DevopsRequest, env: DevopsEnv): Promise<unknown> {
  const [resource, action, ...rest] = req.segments;
  if (resource !== 'automation' || rest.length) return NOT_AUTOMATION;
  const config = automationConfig();
  if (req.method === 'GET') {
    if (action === 'config') return config;
    if (action === 'github')
      return githubStatus({ token: env.githubToken, fetch: env.fetch }, config, {
        envNames: env.githubEnvNames,
        runtimeEnv: env.runtimeEnv,
        source: env.githubTokenSource,
      });
    if (action === 'tree') return repoTree(env, config, req.query);
    if (action === 'file') return repoFile(env, config, req.query);
    if (action === 'index') return repoIndex(env, config, req.query);
  }
  if (req.method === 'GET' && action === 'builds') {
    if (req.query['branch']) return branchBuilds(env, config, validAutomationBranch(req.query['branch'], config));
    const huId = parseId(req.query['huId']);
    const [branch, ...otherBranches] = await automationBranchesOf(
      { token: env.githubToken, fetch: env.fetch },
      config,
      huId,
    );
    if (!branch) throw new DevopsError(404, `La HU ${huId} no tiene rama de automatización (feature/${huId}_…).`);
    return { ...(await branchBuilds(env, config, branch)), otherBranches };
  }
  if (req.method === 'GET' && action === 'result') {
    const releaseId = req.query['releaseId'];
    return stabilizationResult(env, config, releaseId ? parseId(releaseId) : undefined);
  }
  if (req.method !== 'POST') throw new DevopsError(404, 'Ruta no encontrada.');
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const gh: GithubEnv = { token: env.githubToken, fetch: env.fetch };
  if (action === 'validate') return validateRoute(env, config, body);
  if (action === 'branch') {
    const branch =
      typeof body['branch'] === 'string'
        ? validAutomationBranch(body['branch'], config)
        : branchFromHu(body['huId'], body['function']);
    return createAutomationBranch(gh, config, branch);
  }
  if (action === 'commit') {
    const branch = validAutomationBranch(body['branch'], config);
    const files = automationFiles(body['files'], config.root);
    const huId = Number(body['huId']) || Number(AUTOMATION_BRANCH.exec(branch)?.[1]) || undefined;
    // La validación se repite en el servidor: no se sube nada que no pase.
    const check = validateAutomation(files, await baseIndex(env, config), { huId });
    if (!check.ok)
      throw new DevopsError(400, `La automatización no pasa la validación:\n- ${check.errors.join('\n- ')}`);
    const message =
      safeText(typeof body['message'] === 'string' ? body['message'] : '', 300) || `Automatización HU ${huId}`;
    return { ...(await commitAutomationFiles(gh, config, branch, message, files)), warnings: check.warnings };
  }
  if (action === 'pull-request') {
    const branch = validAutomationBranch(body['branch'], config);
    const title = safeText(typeof body['title'] === 'string' ? body['title'] : '', 200) || branch;
    const description = typeof body['description'] === 'string' ? body['description'].slice(0, 6_000) : '';
    return createAutomationPullRequest(gh, config, branch, title, description);
  }
  if (action === 'stabilize') {
    const branch = validAutomationBranch(body['branch'], config);
    const buildId = Number(body['buildId']) || undefined;
    return runStabilization(env, config, branch, buildId, cleanTag(body['onlyTag']));
  }
  throw new DevopsError(404, 'Ruta no encontrada.');
}

// ─── Acceso al repositorio (GitHub vía la conexión del build) ───────────────

interface RepoSource {
  project: string;
  endpointId: string;
  repo: string;
}

let cachedSource: { key: string; source: RepoSource } | undefined;

/** Proyecto y conexión de servicio de GitHub del build configurado (se cachea por organización). */
async function repoSource(env: DevopsEnv, config: AutomationConfig, rawProject?: string): Promise<RepoSource> {
  const project = await resolveProject(env, rawProject || config.project);
  const key = `${env.organization}|${project}|${config.buildDefinitionId}`;
  if (cachedSource?.key === key) return cachedSource.source;
  const def = (await azure(
    env,
    `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/build/definitions/${config.buildDefinitionId}`,
  )) as { repository?: { type?: string; id?: string; properties?: Record<string, string> } };
  const repository = def.repository ?? {};
  const endpointId = repository.properties?.['connectedServiceId'];
  if (repository.type !== 'GitHub' || !endpointId) {
    throw new DevopsError(400, `El build ${config.buildDefinitionId} no usa un repositorio de GitHub.`);
  }
  if ((repository.id || '').toLowerCase() !== config.repo.toLowerCase()) {
    throw new DevopsError(400, `El build ${config.buildDefinitionId} no usa el repositorio ${config.repo}.`);
  }
  const source = { project, endpointId, repo: config.repo };
  cachedSource = { key, source };
  return source;
}

function providerUrl(env: DevopsEnv, s: RepoSource, kind: 'pathcontents' | 'filecontents', ref: string, path: string) {
  const params = [
    `serviceEndpointId=${encodeURIComponent(s.endpointId)}`,
    `repository=${encodeURIComponent(s.repo)}`,
    `commitOrBranch=${encodeURIComponent(ref)}`,
    `path=${encodeURIComponent(path)}`,
  ].join('&');
  return `${orgUrl(env)}/${encodeURIComponent(s.project)}/_apis/sourceProviders/GitHub/${kind}?${params}`;
}

interface PathEntry {
  path: string;
  isContainer?: boolean;
}

async function listDir(env: DevopsEnv, s: RepoSource, ref: string, path: string): Promise<PathEntry[]> {
  const data = (await azure(env, providerUrl(env, s, 'pathcontents', ref, path))) as { value?: PathEntry[] };
  return data.value ?? [];
}

async function readText(env: DevopsEnv, s: RepoSource, ref: string, path: string): Promise<string> {
  const url = `${providerUrl(env, s, 'filecontents', ref, path)}&api-version=7.1`;
  const response = await env.fetch(url, {
    method: 'GET',
    headers: { Authorization: env.authorization, Accept: 'text/plain' },
  });
  if (response.status === 401 || response.status === 403) {
    throw new DevopsError(424, 'Azure DevOps rechazó el PAT.', response.status);
  }
  if (response.status === 404) throw new DevopsError(404, `No existe ${path} en ${ref}.`);
  if (!response.ok || !response.text) throw new DevopsError(502, `No fue posible leer ${path}.`);
  const text = await response.text();
  return text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n…[recortado]` : text;
}

/** Recorre carpetas (en anchura) hasta el tope de entradas, saltando carpetas de build. */
async function walk(env: DevopsEnv, s: RepoSource, ref: string, start: string, max = MAX_TREE_ENTRIES) {
  const files: string[] = [];
  const dirs: string[] = [];
  const queue = [start];
  while (queue.length && files.length + dirs.length < max) {
    const batch = queue.splice(0, 6);
    const listed = await Promise.all(batch.map((p) => listDir(env, s, ref, p)));
    for (const entry of listed.flat()) {
      if (entry.isContainer) {
        dirs.push(entry.path);
        if (!SKIP_DIRS.test(entry.path)) queue.push(entry.path);
      } else {
        files.push(entry.path);
      }
    }
  }
  return { files: files.sort(), dirs: dirs.sort(), truncated: queue.length > 0 };
}

async function repoTree(env: DevopsEnv, config: AutomationConfig, query: DevopsRequest['query']) {
  const s = await repoSource(env, config, query['project']);
  const ref = validRef(query['ref'], config);
  const path = validRepoPath(query['dir'], config);
  if (query['recursive'] === 'true') return { repo: s.repo, ref, path, ...(await walk(env, s, ref, path)) };
  const entries = await listDir(env, s, ref, path);
  return {
    repo: s.repo,
    ref,
    path,
    files: entries.filter((e) => !e.isContainer).map((e) => e.path),
    dirs: entries.filter((e) => e.isContainer).map((e) => e.path),
    truncated: false,
  };
}

async function repoFile(env: DevopsEnv, config: AutomationConfig, query: DevopsRequest['query']) {
  const s = await repoSource(env, config, query['project']);
  const ref = validRef(query['ref'], config);
  const path = validRepoPath(query['file'], config);
  const content = await readText(env, s, ref, path);
  return { repo: s.repo, ref, path, lines: content.split('\n').length, content };
}

// ─── Índice del proyecto de automatización ──────────────────────────────────

export interface StepDef {
  keyword: string;
  expression: string;
  file: string;
  method?: string;
}

export interface JavaClassRef {
  fqn: string;
  name: string;
  kind: string;
  members?: string[];
  extends?: boolean;
  file: string;
}

export interface FeatureRef {
  file: string;
  name: string;
  tags: string[];
  scenarios: { name: string; tags: string[] }[];
}

export interface AutomationIndex {
  repo: string;
  ref: string;
  root: string;
  files: string[];
  steps: StepDef[];
  classes: JavaClassRef[];
  features: FeatureRef[];
  /** Runner → feature que ejecuta (@SelectClasspathResource). */
  runners: { file: string; resource: string }[];
  /** Imports distintos que usa el proyecto (la validación los usa para detectar librerías inventadas). */
  imports?: string[];
}

const STEP_ANNOTATION =
  /@(Given|When|Then|And|But|Dado|Cuando|Entonces|Y|Pero)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:void|\w+)\s+(\w+)/g;

/** Pasos declarados en un step definition de Java (expresión sin escapes de Java). */
export function javaSteps(source: string, file: string): StepDef[] {
  const steps: StepDef[] = [];
  for (const m of source.matchAll(STEP_ANNOTATION)) {
    steps.push({ keyword: m[1], expression: m[2].replace(/\\(.)/g, '$1'), file, method: m[3] });
  }
  return steps;
}

/** Paquete y clase principal de un archivo Java. */
export function javaClass(source: string, file: string): JavaClassRef | undefined {
  const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(source)?.[1];
  const type = /(?:public\s+)?(?:abstract\s+|final\s+)*(class|interface|enum|record)\s+(\w+)/.exec(source);
  if (!type) return undefined;
  const folder =
    /\/(abilities|enums|exceptions|interactions|models|questions|tasks|userinterfaces|utils|runners|stepdefinitions|hooks)\//.exec(
      file,
    )?.[1];
  return {
    fqn: pkg ? `${pkg}.${type[2]}` : type[2],
    name: type[2],
    kind: folder || type[1],
    file,
    members: javaMembers(source),
    extends: javaExtends(source),
  };
}

/** Nombre, tags y escenarios de un .feature (lectura liviana). */
export function featureSummary(source: string, file: string): FeatureRef {
  const lines = source.split(/\r?\n/);
  let pending: string[] = [];
  let name = '';
  let tags: string[] = [];
  const scenarios: FeatureRef['scenarios'] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('@')) pending.push(...line.split(/\s+/).filter((t) => t.startsWith('@')));
    const feature = /^(Feature|Característica|Caracteristica|Funcionalidad)\s*:\s*(.*)$/i.exec(line);
    const scenario = /^(Scenario Outline|Scenario Template|Scenario|Escenario|Esquema del escenario)\s*:\s*(.*)$/i.exec(
      line,
    );
    if (feature) {
      name = feature[2].trim();
      tags = pending;
      pending = [];
    } else if (scenario) {
      scenarios.push({ name: scenario[2].trim(), tags: pending });
      pending = [];
    } else if (line && !line.startsWith('@') && !line.startsWith('#')) {
      pending = pending.length && /^(Background|Antecedentes|Examples|Ejemplos)/i.test(line) ? [] : pending;
    }
  }
  return { file, name, tags, scenarios };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Índice del proyecto: pasos Gherkin con su step definition, clases Screenplay y features con sus tags. */
export async function buildIndex(
  env: DevopsEnv,
  config: AutomationConfig,
  ref: string,
  project?: string,
): Promise<AutomationIndex> {
  const s = await repoSource(env, config, project);
  const tree = await walk(env, s, ref, config.root);
  const wanted = tree.files.filter((f) => /\.(java|feature)$/.test(f));
  const sources = await mapLimit(wanted, 8, async (file) => {
    try {
      return { file, text: await readText(env, s, ref, file) };
    } catch {
      return { file, text: '' };
    }
  });
  const steps: StepDef[] = [];
  const classes: JavaClassRef[] = [];
  const features: FeatureRef[] = [];
  const runners: { file: string; resource: string }[] = [];
  const imports = new Set<string>();
  for (const { file, text } of sources) {
    if (!text) continue;
    if (file.endsWith('.feature')) features.push(featureSummary(text, file));
    else {
      const cls = javaClass(text, file);
      if (cls) classes.push(cls);
      steps.push(...javaSteps(text, file));
      for (const m of text.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)(?:\.\*)?\s*;/gm)) imports.add(m[1]);
      for (const m of text.matchAll(/@SelectClasspathResource\(\s*"([^"]+)"\s*\)/g))
        runners.push({ file, resource: m[1] });
    }
  }
  return {
    repo: s.repo,
    ref,
    root: config.root,
    files: tree.files,
    steps,
    classes,
    features,
    runners,
    imports: [...imports].sort(),
  };
}

const INDEX_TTL_MS = 5 * 60_000;
let cachedIndex: { key: string; at: number; index: AutomationIndex } | undefined;

/** Índice de la rama base, con caché corta (la validación lo usa en cada intento). */
export async function baseIndex(env: DevopsEnv, config: AutomationConfig, project?: string): Promise<AutomationIndex> {
  const key = `${env.organization}|${config.repo}|${config.baseBranch}`;
  if (cachedIndex?.key === key && Date.now() - cachedIndex.at < INDEX_TTL_MS) return cachedIndex.index;
  const index = await buildIndex(env, config, config.baseBranch, project);
  cachedIndex = { key, at: Date.now(), index };
  return index;
}

/** Archivos que manda el agente: [{ path, content }], con límites. */
export function automationFiles(raw: unknown, root?: string): AutomationFile[] {
  if (!Array.isArray(raw)) throw new DevopsError(400, 'Falta files: [{ path, content }].');
  return raw.slice(0, 26).map((f) => {
    const file = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
    const given = typeof file['path'] === 'string' ? file['path'].trim().replace(/^\/+/, '') : '';
    // Rutas relativas al proyecto (src/...) se ubican bajo la raíz del proyecto de automatización.
    const path =
      root && given && !given.startsWith(`${root}/`) && /^(src|build\.gradle|README)/.test(given)
        ? `${root}/${given}`
        : given;
    const content = typeof file['content'] === 'string' ? file['content'] : '';
    if (!path || !SAFE_PATH.test(path)) throw new DevopsError(400, `Ruta de archivo no válida: ${path || '(vacía)'}`);
    return { path, content };
  });
}

function branchFromHu(rawHu: unknown, rawFunction: unknown): string {
  const huId = Number(rawHu);
  if (!Number.isInteger(huId) || huId < 10_000) throw new DevopsError(400, 'Falta huId (id numérico de la HU).');
  if (typeof rawFunction !== 'string' || rawFunction.trim().length < 3) {
    throw new DevopsError(400, 'Falta function (qué automatiza, p. ej. "validación carga masiva").');
  }
  try {
    return automationBranchName(huId, rawFunction);
  } catch (error: unknown) {
    throw new DevopsError(400, (error as Error).message);
  }
}

async function validateRoute(env: DevopsEnv, config: AutomationConfig, body: unknown) {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const files = automationFiles(b['files'], config.root);
  const huId = typeof b['huId'] === 'number' ? b['huId'] : Number(b['huId']) || undefined;
  const index = await baseIndex(env, config);
  return { base: config.baseBranch, ...validateAutomation(files, index, { huId }) };
}

async function repoIndex(env: DevopsEnv, config: AutomationConfig, query: DevopsRequest['query']) {
  const ref = validRef(query['ref'], config);
  return buildIndex(env, config, ref, safeText(query['project'], 64));
}
