import { routeDevops, type DevopsEnv, type FetchResponse } from '../../../../../api/integrations/azure-devops/_devops';
import { validChanges, validFeatureBranch } from '../../../../../api/integrations/azure-devops/_devops-git';

type Route = (url: string, method: string) => { status?: number; body: unknown };

function env(route: Route) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body });
    const { status = 200, body } = route(url, init.method);
    return {
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as FetchResponse;
  };
  const e: DevopsEnv = { organization: 'org', defaultProject: 'Proyecto', authorization: 'Basic X', fetch };
  return { calls, env: e };
}

const post = (repo: string, action: string, body: Record<string, unknown>) => ({
  method: 'POST',
  segments: ['git', repo, action],
  query: {},
  body: { project: 'Proyecto', ...body },
});

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (error: unknown) {
    return (error as { status: number }).status;
  }
}

const HEAD = 'a'.repeat(40);
/** Azure falso: proyecto, repo con trunk y refs que existen. */
function azure(existing: string[] = ['trunk']) {
  return env((url, method) => {
    if (url.includes('/refs?filter=')) {
      const name = (new URL(url).searchParams.get('filter') ?? '').replace(/^heads\//, '');
      return { body: { value: existing.includes(name) ? [{ name: `refs/heads/${name}`, objectId: HEAD }] : [] } };
    }
    if (url.includes('/refs') && method === 'POST') return { body: { value: [{ success: true }] } };
    if (url.includes('/pushes')) return { body: { pushId: 1, commits: [{ commitId: 'c'.repeat(40) }] } };
    if (url.includes('/pullrequests'))
      return {
        body: { pullRequestId: 7, isDraft: true, repository: { webUrl: 'https://dev.azure.com/org/P/_git/r' } },
      };
    return { body: { defaultBranch: 'refs/heads/trunk', name: 'Proyecto' } };
  });
}

describe('Backend devops · repositorio deshabilitado en Azure', () => {
  const repos = [
    { id: '1', name: 'activo' },
    { id: '2', name: 'movido', isDisabled: true },
  ];
  const { env: e } = env((url) =>
    url.endsWith('repositories?api-version=7.1')
      ? { body: { value: repos } }
      : url.includes('/_apis/git/')
        ? { status: 404, body: {} }
        : { body: { name: 'Proyecto' } },
  );
  const read = (repo: string) =>
    routeDevops(
      { method: 'GET', segments: ['api'], query: { route: `Proyecto/_apis/git/repositories/${repo}/refs` } },
      e,
    );

  it('al leer o escribir dice que está deshabilitado, no que no existe', async () => {
    await expectAsync(read('movido')).toBeRejectedWithError(/deshabilitado en Azure Repos/);
    await expectAsync(routeDevops(post('movido', 'branches', { name: 'feature/1_x' }), e)).toBeRejectedWithError(
      /deshabilitado en Azure Repos/,
    );
  });

  it('si el repo está activo o no aparece, conserva el error original', async () => {
    await expectAsync(read('activo')).toBeRejectedWithError(/No existe en Azure DevOps/);
    await expectAsync(read('otro')).toBeRejectedWithError(/No existe en Azure DevOps/);
  });
});

describe('Backend devops · Git (fase 7)', () => {
  it('validFeatureBranch solo acepta feature/*', () => {
    expect(validFeatureBranch('refs/heads/feature/123_fix')).toBe('feature/123_fix');
    for (const bad of [
      'main',
      'trunk',
      'develop',
      'feature/',
      'feature/a..b',
      'feature//x',
      'feature/x.lock',
      'xfeature/a',
    ]) {
      expect(() => validFeatureBranch(bad))
        .withContext(bad)
        .toThrow();
    }
  });

  it('validChanges: rutas del repo, sin "..", sin .git y con límites', () => {
    expect(() => validChanges([{ path: 'a.yml', changeType: 'add', content: '' }])).toThrow();
    expect(() => validChanges([{ path: '/a/../b', changeType: 'add', content: '' }])).toThrow();
    expect(() => validChanges([{ path: '/.git/config', changeType: 'edit', content: '' }])).toThrow();
    expect(() => validChanges([{ path: '/a', changeType: 'rename', content: '' }])).toThrow();
    expect(() =>
      validChanges(Array.from({ length: 21 }, (_, i) => ({ path: `/f${i}`, changeType: 'delete' }))),
    ).toThrow();
    expect(() => validChanges([{ path: '/big', changeType: 'add', content: 'x'.repeat(200 * 1024 + 1) }])).toThrow();
    expect(validChanges([{ path: '/a.yml', changeType: 'delete', content: 'ignorado' }])).toEqual([
      { path: '/a.yml', changeType: 'delete' },
    ]);
  });

  it('crea la rama feature desde la principal', async () => {
    const { calls, env: e } = azure();
    const result = await routeDevops(post('repo', 'branches', { name: 'feature/1_fix' }), e);
    expect(result).toEqual({ branch: 'feature/1_fix', from: 'trunk', commit: HEAD });
    const create = calls.find((c) => c.method === 'POST')!;
    expect(create.url).toContain('/_apis/git/repositories/repo/refs');
    expect(JSON.parse(create.body!)).toEqual([
      { name: 'refs/heads/feature/1_fix', oldObjectId: '0'.repeat(40), newObjectId: HEAD },
    ]);
  });

  it('no crea ramas protegidas ni repetidas', async () => {
    const { calls, env: e } = azure(['trunk', 'feature/ya']);
    expect(await statusOf(routeDevops(post('repo', 'branches', { name: 'main' }), e))).toBe(400);
    expect(await statusOf(routeDevops(post('repo', 'branches', { name: 'feature/ya' }), e))).toBe(409);
    expect(calls.some((c) => c.method === 'POST')).toBeFalse();
  });

  it('commit: solo en una rama feature/* que exista', async () => {
    const { calls, env: e } = azure(['trunk', 'feature/1']);
    const changes = [{ path: '/azure-pipelines.yml', changeType: 'edit', content: 'steps: []' }];
    expect(await statusOf(routeDevops(post('repo', 'pushes', { branch: 'trunk', message: 'x', changes }), e))).toBe(
      400,
    );
    expect(await statusOf(routeDevops(post('repo', 'pushes', { branch: 'feature/2', message: 'x', changes }), e))).toBe(
      404,
    );
    const result = await routeDevops(post('repo', 'pushes', { branch: 'feature/1', message: 'Ajuste', changes }), e);
    expect(result).toEqual(jasmine.objectContaining({ branch: 'feature/1', files: 1 }));
    const push = JSON.parse(calls.find((c) => c.url.includes('/pushes'))!.body!);
    expect(push.refUpdates).toEqual([{ name: 'refs/heads/feature/1', oldObjectId: HEAD }]);
    expect(push.commits[0].changes[0]).toEqual({
      changeType: 'edit',
      item: { path: '/azure-pipelines.yml' },
      newContent: { content: 'steps: []', contentType: 'rawtext' },
    });
  });

  it('PR: origen feature/*, destino por defecto la principal y en borrador', async () => {
    const { calls, env: e } = azure();
    expect(await statusOf(routeDevops(post('repo', 'pullrequests', { source: 'develop', title: 'x' }), e))).toBe(400);
    const result = await routeDevops(post('repo', 'pullrequests', { source: 'feature/1', title: 'Fix' }), e);
    expect(result).toEqual(jasmine.objectContaining({ id: 7, target: 'trunk', draft: true }));
    const body = JSON.parse(calls.find((c) => c.url.includes('/pullrequests'))!.body!);
    expect(body).toEqual(
      jasmine.objectContaining({
        sourceRefName: 'refs/heads/feature/1',
        targetRefName: 'refs/heads/trunk',
        isDraft: true,
      }),
    );
  });

  it('repositorio no válido o acción desconocida', async () => {
    const { env: e } = azure();
    expect(await statusOf(routeDevops(post('../x', 'branches', { name: 'feature/1' }), e))).toBe(400);
    expect(await statusOf(routeDevops(post('repo', 'merge', {}), e))).toBe(404);
  });
});
