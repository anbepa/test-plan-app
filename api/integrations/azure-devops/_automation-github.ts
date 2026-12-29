/**
 * Etapa 8 · Escritura en el repositorio de automatización (GitHub): rama feature/<HU>_<Funcion>,
 * commit atómico solo de archivos nuevos (validados antes en el servidor) y pull request en borrador.
 *
 * Seguridad:
 * - Token en GITHUB_TOKEN (variable de entorno del servidor); nunca viaja al navegador.
 * - Solo el repositorio configurado; solo ramas feature/<idHU>_<Funcion>; nunca la rama base.
 * - Nunca hace merge ni force push.
 */
import { AUTOMATION_BRANCH, type AutomationFile } from './_automation-validate';
import { DevopsError, type Fetcher } from './_devops';
import type { AutomationConfig } from './_devops-automation';

export interface GithubEnv {
  token?: string;
  fetch: Fetcher;
}

const API = 'https://api.github.com';

function requireToken(gh: GithubEnv): string {
  if (!gh.token) {
    throw new DevopsError(
      424,
      'No hay token de GitHub: configura la conexión de GitHub en Configuración (token con permiso de escritura en el repositorio de automatización y autorizado para el SSO de la organización).',
    );
  }
  return gh.token;
}

export function validAutomationBranch(raw: unknown, config: AutomationConfig): string {
  const branch = typeof raw === 'string' ? raw.trim().replace(/^refs\/heads\//, '') : '';
  if (!AUTOMATION_BRANCH.test(branch)) {
    throw new DevopsError(
      400,
      'La rama debe ser feature/<idHU>_<FuncionEnCamelCase> (p. ej. feature/7952558_ValidacionCargaMasiva).',
    );
  }
  if (branch === config.baseBranch) throw new DevopsError(400, 'No se escribe en la rama base.');
  return branch;
}

async function github(gh: GithubEnv, path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const response = await gh.fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${requireToken(gh)}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'test-plan-app-qa-agent',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.ok) return response.json();
  let detail = '';
  try {
    detail = String(((await response.json()) as { message?: string }).message ?? '');
  } catch {
    detail = '';
  }
  if (response.status === 401) throw new DevopsError(424, 'GitHub rechazó el token (GITHUB_TOKEN inválido o vencido).');
  if (response.status === 403) {
    throw new DevopsError(
      424,
      /SAML|SSO/i.test(detail)
        ? 'El token de GitHub no está autorizado para el SSO de la organización (Configure SSO → Authorize).'
        : `GitHub negó el permiso (el token necesita escritura en el repositorio). ${detail}`.trim(),
    );
  }
  if (response.status === 404)
    throw new DevopsError(404, 'GitHub: no existe o el token no tiene acceso al repositorio.');
  if (response.status === 422) throw new DevopsError(409, `GitHub: ${detail || 'pedido no válido'}.`);
  throw new DevopsError(502, `GitHub respondió ${response.status}. ${detail}`.trim());
}

const repoPath = (config: AutomationConfig) => `/repos/${config.repo}`;

async function headSha(gh: GithubEnv, config: AutomationConfig, branch: string): Promise<string> {
  const ref = (await github(
    gh,
    `${repoPath(config)}/git/ref/heads/${encodeURIComponent(branch).replace(/%2F/g, '/')}`,
  )) as {
    object?: { sha?: string };
  };
  if (!ref.object?.sha) throw new DevopsError(404, `No existe la rama ${branch}.`);
  return ref.object.sha;
}

/** Ramas de automatización de una HU (feature/<HU>_…): el usuario suele dar solo el número de la HU. */
export async function automationBranchesOf(gh: GithubEnv, config: AutomationConfig, huId: number): Promise<string[]> {
  const refs = (await github(gh, `${repoPath(config)}/git/matching-refs/heads/feature/${huId}_`)) as { ref?: string }[];
  return refs
    .map((item) => (item.ref ?? '').replace(/^refs\/heads\//, ''))
    .filter((name) => AUTOMATION_BRANCH.test(name));
}

/** Crea la rama desde la rama base. Si ya existe, la devuelve sin cambios. */
export async function createAutomationBranch(gh: GithubEnv, config: AutomationConfig, branch: string) {
  let existing: string | undefined;
  try {
    existing = await headSha(gh, config, branch);
  } catch (error: unknown) {
    if (!(error instanceof DevopsError) || error.status !== 404) throw error;
  }
  if (existing) return { branch, created: false, sha: existing, base: config.baseBranch };
  const sha = await headSha(gh, config, config.baseBranch);
  await github(gh, `${repoPath(config)}/git/refs`, 'POST', { ref: `refs/heads/${branch}`, sha });
  return {
    branch,
    created: true,
    sha,
    base: config.baseBranch,
    url: `https://github.com/${config.repo}/tree/${branch}`,
  };
}

/** Un solo commit con todos los archivos (árbol nuevo sobre el último commit de la rama). */
export async function commitAutomationFiles(
  gh: GithubEnv,
  config: AutomationConfig,
  branch: string,
  message: string,
  files: AutomationFile[],
) {
  const parent = await headSha(gh, config, branch);
  const commit = (await github(gh, `${repoPath(config)}/git/commits/${parent}`)) as { tree?: { sha?: string } };
  const tree = (await github(gh, `${repoPath(config)}/git/trees`, 'POST', {
    base_tree: commit.tree?.sha,
    tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
  })) as { sha: string };
  const created = (await github(gh, `${repoPath(config)}/git/commits`, 'POST', {
    message,
    tree: tree.sha,
    parents: [parent],
  })) as { sha: string; html_url?: string };
  await github(gh, `${repoPath(config)}/git/refs/heads/${branch}`, 'PATCH', { sha: created.sha, force: false });
  return { branch, commit: created.sha, files: files.map((f) => f.path), url: created.html_url };
}

/** Pull request en borrador de la rama feature hacia la rama base (nunca se hace merge). */
export async function createAutomationPullRequest(
  gh: GithubEnv,
  config: AutomationConfig,
  branch: string,
  title: string,
  description: string,
) {
  const pr = (await github(gh, `${repoPath(config)}/pulls`, 'POST', {
    title,
    head: branch,
    base: config.baseBranch,
    body: description,
    draft: true,
  })) as { number: number; html_url?: string };
  return { number: pr.number, url: pr.html_url, draft: true, base: config.baseBranch, branch };
}

/** Diagnóstico de solo lectura: ¿hay token, ve el repo y puede escribir? (no crea ni cambia nada). */
export async function githubStatus(
  gh: GithubEnv,
  config: AutomationConfig,
  diag: { envNames?: string[]; runtimeEnv?: string; source?: string } = {},
) {
  const info = { tokenSource: diag.source, runtimeEnv: diag.runtimeEnv, envNamesFound: diag.envNames ?? [] };
  if (!gh.token) return { configured: false, repo: config.repo, canRead: false, canWrite: false, ...info };
  try {
    const repo = (await github(gh, repoPath(config))) as {
      full_name?: string;
      default_branch?: string;
      permissions?: { push?: boolean; pull?: boolean };
    };
    return {
      configured: true,
      repo: repo.full_name || config.repo,
      defaultBranch: repo.default_branch,
      canRead: true,
      canWrite: !!repo.permissions?.push,
      ...info,
    };
  } catch (error: unknown) {
    return {
      configured: true,
      repo: config.repo,
      canRead: false,
      canWrite: false,
      problem: error instanceof Error ? error.message : String(error),
      ...info,
    };
  }
}

const TOKEN_NAMES = ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT', 'GIT_TOKEN', 'GITHUB_ACCESS_TOKEN'];

/** Token de GitHub de las variables de entorno (acepta los nombres habituales) y los NOMBRES parecidos, sin valores. */
export function githubTokenFromEnv(env: Record<string, string | undefined>): { token?: string; names: string[] } {
  const names = Object.keys(env)
    .filter((k) => /git|^gh_/i.test(k) && !/^VERCEL_GIT_/.test(k))
    .sort();
  const name = TOKEN_NAMES.find((n) => (env[n] ?? '').trim());
  return { token: name ? env[name]!.trim() : undefined, names };
}
