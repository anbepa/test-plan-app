/**
 * Escrituras Git en Azure Repos para el Agente de QA: crear una rama, hacer un commit y abrir un
 * pull request. Llegan aquí solo después de la doble confirmación del usuario en el chat, y aun así
 * el backend aplica sus propias reglas:
 * - Solo se crean ramas y se hacen commits en ramas `feature/*`. Nunca en main, master, develop,
 *   trunk ni release.
 * - El pull request debe salir de una rama `feature/*` y se crea en borrador salvo que se pida lo
 *   contrario (nadie aprueba ni completa PRs desde aquí).
 * - Límites de tamaño: 20 archivos por commit, 200 KB por archivo y 1 MB en total.
 */
import { DevopsError, azure, orgUrl, resolveProject, safeText, type DevopsEnv } from './_devops';

export const FEATURE_BRANCH = /^feature\/[A-Za-z0-9][A-Za-z0-9._\-/]{0,150}$/;
const PROTECTED = /^(main|master|develop|development|trunk|release(\/.*)?|hotfix(\/.*)?)$/i;
const REPO_NAME = /^[\p{L}\p{N}_.\-]{1,100}$/u;
const ZERO = '0'.repeat(40);
export const GIT_LIMITS = { files: 20, fileBytes: 200 * 1024, totalBytes: 1024 * 1024 };

/** Rama donde se puede escribir: feature/*, sin "..", "//", final "/" o ".lock". */
export function validFeatureBranch(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/^refs\/heads\//, '') : '';
  if (
    !FEATURE_BRANCH.test(name) ||
    name.includes('..') ||
    name.includes('//') ||
    name.endsWith('/') ||
    name.endsWith('.lock')
  ) {
    throw new DevopsError(
      400,
      'Solo se puede escribir en ramas feature/* (por ejemplo feature/12345_ajuste-pipeline).',
    );
  }
  return name;
}

/** Rama existente para leer (base de la rama nueva o destino del PR). */
function branchName(raw: unknown, key: string): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/^refs\/heads\//, '') : '';
  if (!name || name.length > 200 || name.includes('..') || /[\s~^:?*[\\]/.test(name)) {
    throw new DevopsError(400, `${key} no es un nombre de rama válido.`);
  }
  return name;
}

function text(body: Record<string, unknown>, key: string, max: number, required = false): string | undefined {
  const value = body[key];
  if (value === undefined || value === null || value === '') {
    if (required) throw new DevopsError(400, `Falta ${key}.`);
    return undefined;
  }
  if (typeof value !== 'string') throw new DevopsError(400, `${key} debe ser texto.`);
  return safeText(value, max);
}

export async function routeGit(
  env: DevopsEnv,
  rawRepo: string,
  action: string | undefined,
  body: Record<string, unknown>,
): Promise<unknown> {
  const repo = decodeURIComponent(rawRepo || '');
  if (!REPO_NAME.test(repo)) throw new DevopsError(400, 'Repositorio no válido.');
  const project = await resolveProject(env, text(body, 'project', 64));
  const repoUrl = `${orgUrl(env)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repo)}`;
  const write = { branches: createBranch, pushes: pushChanges, pullrequests: createPullRequest }[action ?? ''];
  if (!write) throw new DevopsError(404, 'Ruta no encontrada.');
  try {
    return await write(env, repoUrl, body);
  } catch (error: unknown) {
    throw await explainMissingRepo(env, repoUrl, error);
  }
}

const REPO_URL = /^(.*\/_apis\/git\/repositories)\/([^/?]+)/;

/**
 * Azure responde «no existe» cuando el repositorio está deshabilitado (lo usual tras moverlo a GitHub).
 * Si es el caso, el error lo dice; así no se busca el repo con otros nombres.
 */
export async function explainMissingRepo(env: DevopsEnv, url: string, error: unknown): Promise<unknown> {
  const match = REPO_URL.exec(url);
  if (!match || !(error instanceof DevopsError) || error.status !== 404) return error;
  const name = decodeURIComponent(match[2]).toLowerCase();
  const list = (await azure(env, match[1]).catch(() => null)) as { value?: AzureRepoRow[] } | null;
  const repo = list?.value?.find((r) => r.name.toLowerCase() === name || r.id === name);
  if (!repo?.isDisabled) return error;
  return new DevopsError(
    409,
    `El repositorio ${repo.name} está deshabilitado en Azure Repos: ahí no se puede leer ni escribir (su código puede estar en GitHub).`,
  );
}

interface AzureRepoRow {
  id: string;
  name: string;
  isDisabled?: boolean;
}

async function headOf(env: DevopsEnv, repoUrl: string, branch: string): Promise<string | undefined> {
  const data = (await azure(env, `${repoUrl}/refs?filter=${encodeURIComponent(`heads/${branch}`)}`)) as {
    value?: { name: string; objectId: string }[];
  };
  return data.value?.find((r) => r.name === `refs/heads/${branch}`)?.objectId;
}

async function defaultBranch(env: DevopsEnv, repoUrl: string): Promise<string> {
  const repo = (await azure(env, repoUrl)) as { defaultBranch?: string };
  if (!repo.defaultBranch) throw new DevopsError(400, 'El repositorio no tiene rama principal: indica la rama base.');
  return repo.defaultBranch.replace(/^refs\/heads\//, '');
}

async function createBranch(env: DevopsEnv, repoUrl: string, body: Record<string, unknown>) {
  const name = validFeatureBranch(body['name']);
  const from = body['from'] ? branchName(body['from'], 'from') : await defaultBranch(env, repoUrl);
  if (await headOf(env, repoUrl, name)) throw new DevopsError(409, `La rama ${name} ya existe.`);
  const base = await headOf(env, repoUrl, from);
  if (!base) throw new DevopsError(404, `No existe la rama base ${from}.`);
  const result = (await azure(env, `${repoUrl}/refs`, 'POST', [
    { name: `refs/heads/${name}`, oldObjectId: ZERO, newObjectId: base },
  ])) as { value?: { success?: boolean; customMessage?: string }[] };
  const ref = result.value?.[0];
  if (!ref?.success)
    throw new DevopsError(400, `Azure DevOps no creó la rama${ref?.customMessage ? `: ${ref.customMessage}` : '.'}`);
  return { branch: name, from, commit: base };
}

interface GitChange {
  path: string;
  changeType: 'add' | 'edit' | 'delete';
  content?: string;
}

/** Cambios del commit validados (rutas absolutas del repo, sin "..", tamaños acotados). */
export function validChanges(raw: unknown): GitChange[] {
  if (!Array.isArray(raw) || !raw.length) throw new DevopsError(400, 'Faltan los cambios del commit.');
  if (raw.length > GIT_LIMITS.files) throw new DevopsError(400, `Máximo ${GIT_LIMITS.files} archivos por commit.`);
  let total = 0;
  const seen = new Set<string>();
  return raw.map((item) => {
    const c = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const path = typeof c['path'] === 'string' ? c['path'].trim() : '';
    if (!/^\/[^\0]{1,400}$/.test(path) || path.split('/').some((part) => part === '..' || part === '.')) {
      throw new DevopsError(400, `Ruta no válida: ${path || '(vacía)'}. Usa rutas del repo que empiecen con "/".`);
    }
    if (/^\/\.git(\/|$)/i.test(path)) throw new DevopsError(400, 'No se puede tocar la carpeta .git.');
    if (seen.has(path)) throw new DevopsError(400, `Archivo repetido: ${path}.`);
    seen.add(path);
    const changeType = c['changeType'];
    if (changeType !== 'add' && changeType !== 'edit' && changeType !== 'delete') {
      throw new DevopsError(400, `changeType de ${path} debe ser add, edit o delete.`);
    }
    if (changeType === 'delete') return { path, changeType };
    if (typeof c['content'] !== 'string') throw new DevopsError(400, `Falta el contenido de ${path}.`);
    const size = new TextEncoder().encode(c['content']).length;
    if (size > GIT_LIMITS.fileBytes) throw new DevopsError(413, `${path} supera 200 KB.`);
    total += size;
    if (total > GIT_LIMITS.totalBytes) throw new DevopsError(413, 'El commit supera 1 MB.');
    return { path, changeType, content: c['content'] };
  });
}

async function pushChanges(env: DevopsEnv, repoUrl: string, body: Record<string, unknown>) {
  const branch = validFeatureBranch(body['branch']);
  const message = text(body, 'message', 1000, true)!;
  const changes = validChanges(body['changes']);
  const head = await headOf(env, repoUrl, branch);
  if (!head) throw new DevopsError(404, `No existe la rama ${branch}: créala primero.`);
  const push = (await azure(env, `${repoUrl}/pushes`, 'POST', {
    refUpdates: [{ name: `refs/heads/${branch}`, oldObjectId: head }],
    commits: [
      {
        comment: message,
        changes: changes.map((c) => ({
          changeType: c.changeType,
          item: { path: c.path },
          ...(c.changeType === 'delete' ? {} : { newContent: { content: c.content, contentType: 'rawtext' } }),
        })),
      },
    ],
  })) as { commits?: { commitId: string; url?: string }[]; pushId?: number };
  const commit = push.commits?.[0]?.commitId;
  return { branch, commit, files: changes.length, pushId: push.pushId };
}

async function createPullRequest(env: DevopsEnv, repoUrl: string, body: Record<string, unknown>) {
  const source = validFeatureBranch(body['source']);
  const target = body['target'] ? branchName(body['target'], 'target') : await defaultBranch(env, repoUrl);
  if (source === target) throw new DevopsError(400, 'La rama origen y destino son la misma.');
  if (PROTECTED.test(source)) throw new DevopsError(400, 'La rama origen debe ser feature/*.');
  const pr = (await azure(env, `${repoUrl}/pullrequests`, 'POST', {
    sourceRefName: `refs/heads/${source}`,
    targetRefName: `refs/heads/${target}`,
    title: text(body, 'title', 400, true),
    description: text(body, 'description', 4000) ?? '',
    isDraft: body['draft'] !== false,
  })) as { pullRequestId: number; status?: string; isDraft?: boolean; repository?: { webUrl?: string } };
  const url = pr.repository?.webUrl ? `${pr.repository.webUrl}/pullrequest/${pr.pullRequestId}` : undefined;
  return { id: pr.pullRequestId, source, target, draft: pr.isDraft ?? body['draft'] !== false, url };
}
