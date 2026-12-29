import * as azure from '../../../../../api/integrations/code-agent/_azure-repos-core';
import { http } from '../../../../../api/integrations/code-agent/_code-http';
import * as github from '../../../../../api/integrations/code-agent/_github-repos-core';
import { fakeFetch, quietConsole, useNodeGlobals, type FakeCall, type FakeReply } from './api-fakes.spec';

type Route = (url: string, init: FakeCall['init']) => FakeReply | Error;

/** Reemplaza el `fetch` de los núcleos durante la prueba. */
function network(route: Route) {
  const fake = fakeFetch(route);
  http.fetch = fake.fetch as unknown as typeof http.fetch;
  return fake.calls;
}

const originalFetch = http.fetch;
const AZURE = 'https://dev.azure.com/mi%20org';
// Cada prueba arma solo los parámetros que usa y lee la respuesta como la recibe el navegador (JSON sin tipo).
const azureRoute = (params: Record<string, unknown>): Promise<any> =>
  azure.handleCodeAgentRoute({ organization: 'mi org', pat: 'pat-falso', query: {}, body: {}, ...params } as never);
const githubRoute = (params: Record<string, unknown>): Promise<any> =>
  github.handleGithubRoute({
    owner: 'mi-org',
    repoFilter: '',
    token: 'token-falso',
    query: {},
    body: {},
    ...params,
  } as never);

describe('api/integrations/code-agent · Azure Repos', () => {
  useNodeGlobals();
  quietConsole();
  afterEach(() => (http.fetch = originalFetch));

  it('lista repositorios del proyecto con el PAT, sin deshabilitados y ordenados', async () => {
    const calls = network(() => ({
      body: {
        value: [
          { id: '2', name: 'b-api', defaultBranch: 'refs/heads/develop', project: { id: 'p1' } },
          { id: '1', name: 'a-web', defaultBranch: 'refs/heads/main', project: { id: 'p1' } },
          { id: '3', name: 'viejo', isDisabled: true },
        ],
      },
    }));
    const repos = await azureRoute({ route: 'repositories', method: 'GET', query: { project: 'Canales' } });
    expect(calls[0].url).toBe(`${AZURE}/Canales/_apis/git/repositories?api-version=7.1`);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers!['Authorization']).toBe(`Basic ${btoa(':pat-falso')}`);
    expect(repos).toEqual([
      { id: '1', name: 'a-web', defaultBranch: 'main', projectId: 'p1' },
      { id: '2', name: 'b-api', defaultBranch: 'develop', projectId: 'p1' },
    ]);
  });

  it('lista proyectos y exige los campos obligatorios', async () => {
    network(() => ({
      body: {
        value: [
          { id: 'b', name: 'Zeta' },
          { id: 'a', name: 'Alfa' },
        ],
      },
    }));
    expect(await azureRoute({ route: 'projects', method: 'GET' })).toEqual([
      { id: 'a', name: 'Alfa' },
      { id: 'b', name: 'Zeta' },
    ]);
    await expectAsync(azureRoute({ route: 'repositories', method: 'GET' })).toBeRejectedWith(
      jasmine.objectContaining({ status: 400, message: 'El campo "project" es obligatorio.' }),
    );
  });

  it('lee archivos con número de línea, rango y secretos enmascarados; rechaza archivos no permitidos', async () => {
    const content = ['const a = 1;', 'const password = "abc12345";', 'export {};'].join('\n');
    const calls = network(() => ({ body: { content } }));
    const [file, blocked] = await azureRoute({
      route: 'files',
      method: 'POST',
      body: {
        project: 'Canales',
        repositoryId: 'r1',
        branch: 'refs/heads/main',
        files: [{ path: 'src/app.ts', startLine: 2, endLine: 3 }, { path: '/.env' }],
      },
    });
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe(
      `${AZURE}/Canales/_apis/git/repositories/r1/items?path=%2Fsrc%2Fapp.ts&includeContent=true` +
        '&versionDescriptor.version=main&versionDescriptor.versionType=branch&api-version=7.1',
    );
    expect(file).toEqual({
      path: '/src/app.ts',
      totalLines: 3,
      startLine: 2,
      endLine: 3,
      truncated: false,
      content: '2| const password = "***REDACTED***";\n3| export {};\n',
    });
    expect(blocked.error).toContain('Archivo no permitido');
  });

  it('busca términos en los archivos indicados (solo legibles) y devuelve línea y texto', async () => {
    network((url) => ({
      body: { content: url.includes('a.ts') ? 'uno\n  calcularPago(total)\n' : 'nada que ver' },
    }));
    const result = await azureRoute({
      route: 'search',
      method: 'POST',
      body: {
        project: 'Canales',
        repositoryId: 'r1',
        commit: 'a'.repeat(40),
        terms: ['PAGO', 'x'],
        paths: ['/src/a.ts', '/src/b.ts', '/node_modules/c.js'],
      },
    });
    expect(result).toEqual({
      searchedFiles: 2,
      matches: [{ path: '/src/a.ts', line: 2, text: 'calcularPago(total)' }],
    });
  });

  it('errores de permisos: PAT inválido (401 o 203), sin alcance de código (403) y recurso inexistente (404)', async () => {
    const cases: [number, number, string][] = [
      [401, 401, 'PAT inválido, vencido o revocado.'],
      [203, 401, 'PAT inválido, vencido o revocado.'],
      [403, 403, 'Code (Read)'],
      [404, 404, 'No se encontró el recurso en Azure Repos'],
      [500, 502, 'No fue posible consultar Azure Repos en este momento.'],
    ];
    for (const [azureStatus, status, message] of cases) {
      network(() => ({ status: azureStatus, body: {} }));
      await expectAsync(azureRoute({ route: 'projects', method: 'GET' })).toBeRejectedWith(
        jasmine.objectContaining({ name: 'CodeAgentError', status, message: jasmine.stringContaining(message) }),
      );
    }
  });

  it('fallo de red (502) y tiempo de espera (504)', async () => {
    network(() => new Error('socket hang up'));
    await expectAsync(azureRoute({ route: 'projects', method: 'GET' })).toBeRejectedWith(
      jasmine.objectContaining({ status: 502, message: 'Error de conexión con Azure Repos.' }),
    );
    network(() => new Error('The user aborted a request.'));
    await expectAsync(azureRoute({ route: 'projects', method: 'GET' })).toBeRejectedWith(
      jasmine.objectContaining({ status: 504 }),
    );
  });

  it('historial: últimos commits de la rama, con la primera línea del mensaje', async () => {
    const calls = network(() => ({
      body: { value: [{ commitId: 'abcdef1234', comment: 'fix: x\n\ndetalle', author: { name: 'Ana', date: 'D' } }] },
    }));
    const query = { project: 'P', repositoryId: 'r', branch: 'refs/heads/dev', top: '500' };
    expect(await azureRoute({ route: 'commits', method: 'GET', query })).toEqual([
      { id: 'abcdef12', author: 'Ana', date: 'D', message: 'fix: x' },
    ]);
    expect(calls[0].url).toContain('/commits?searchCriteria.$top=50&searchCriteria.itemVersion.version=dev&');
  });

  it('ruta desconocida: 404 sin consultar Azure', async () => {
    const calls = network(() => ({ body: {} }));
    await expectAsync(azureRoute({ route: 'borrar', method: 'POST' })).toBeRejectedWith(
      jasmine.objectContaining({ status: 404, message: 'Recurso del agente de código no encontrado.' }),
    );
    expect(calls.length).toBe(0);
  });
});

describe('api/integrations/code-agent · GitHub', () => {
  useNodeGlobals();
  quietConsole();
  afterEach(() => (http.fetch = originalFetch));

  it('lista repositorios por prefijo (búsqueda), sin archivados y ordenados', async () => {
    const calls = network((url) => {
      if (url.includes('/search/repositories')) {
        return {
          body: {
            items: [
              { name: 'NU01_SAF_B', default_branch: 'develop' },
              { name: 'NU01_SAF_A', archived: true },
              { name: 'NU01_SAF_C' },
              { name: 'OTRO' },
            ],
          },
        };
      }
      return { status: 404, body: {} };
    });
    const repos = await githubRoute({ route: 'repositories', method: 'GET', repoFilter: 'NU01_SAF' });
    expect(calls[0].url).toBe(
      `https://api.github.com/search/repositories?q=${encodeURIComponent('nu01_saf in:name org:mi-org')}&per_page=100&page=1`,
    );
    expect(calls[0].init.headers).toEqual(
      jasmine.objectContaining({ Authorization: 'Bearer token-falso', 'X-GitHub-Api-Version': '2022-11-28' }),
    );
    expect(calls[1].url).toBe('https://api.github.com/repos/mi-org/nu01_saf');
    expect(repos).toEqual([
      { id: 'NU01_SAF_B', name: 'NU01_SAF_B', defaultBranch: 'develop', projectId: 'mi-org' },
      { id: 'NU01_SAF_C', name: 'NU01_SAF_C', defaultBranch: 'main', projectId: 'mi-org' },
    ]);
  });

  it('cambios de una HU: dice si el commit integrado por el PR ya está en la rama principal', async () => {
    let ahead = 3;
    const calls = network((url) => {
      if (url.includes('/search/issues')) {
        const item = { repository_url: 'x/repos/mi-org/ms_x', number: 5, title: 'HU 7952000', pull_request: {} };
        return { body: { items: [item] } };
      }
      if (url.endsWith('/repos/mi-org/ms_x')) return { body: { default_branch: 'trunk' } };
      if (url.includes('/compare/trunk...merge5')) return ahead < 0 ? { status: 500 } : { body: { ahead_by: ahead } };
      if (url.includes('/compare/')) {
        const files = [{ filename: 'src/A.java', status: 'modified' }];
        return { body: { files, merge_base_commit: { sha: 'base0' } } };
      }
      if (url.includes('/pulls/5')) {
        const base = { ref: 'release/current', sha: 'b1', repo: { name: 'ms_x' } };
        const merged = { merged_at: '2026-01-01T00:00:00Z', merge_commit_sha: 'merge5' };
        return {
          body: {
            number: 5,
            title: 'HU 7952000',
            state: 'closed',
            head: { ref: 'feature/x', sha: 'h1' },
            base,
            ...merged,
          },
        };
      }
      return { body: [] };
    });
    const mainBranch = async () =>
      (await githubRoute({ route: 'work-item-changes', method: 'GET', query: { workItemId: '7952000' } })).groups[0]
        .defaultBranch;
    expect(await mainBranch()).toEqual({ name: 'trunk', included: false });
    expect(calls.some((c) => c.url.includes('/compare/trunk...merge5'))).toBeTrue();
    ahead = 0;
    expect(await mainBranch()).toEqual({ name: 'trunk', included: true });
    ahead = -1;
    expect(await mainBranch()).toBeUndefined();
  });

  it('sin filtro lista los repos de la organización; si no es organización, los del usuario', async () => {
    const calls = network((url) =>
      url.includes('/orgs/') ? { status: 404, body: { message: 'Not Found' } } : { body: [{ name: 'personal' }] },
    );
    const repos = await githubRoute({ route: 'repositories', method: 'GET' });
    expect(calls.map((call) => call.url.split('?')[0])).toEqual([
      'https://api.github.com/orgs/mi-org/repos',
      'https://api.github.com/users/mi-org/repos',
    ]);
    expect(repos).toEqual([{ id: 'personal', name: 'personal', defaultBranch: 'main', projectId: 'mi-org' }]);
  });

  it('busca repositorios por nombre (mín. 2 caracteres) e incluye el nombre exacto aunque no esté indexado', async () => {
    network((url) =>
      url.includes('/search/repositories') ? { body: { items: [{ name: 'pagos-web' }] } } : { body: { name: 'pagos' } },
    );
    const repos = await githubRoute({ route: 'repositories', method: 'GET', query: { search: 'pagos' } });
    expect(repos.map((repo: { name: string }) => repo.name)).toEqual(['pagos', 'pagos-web']);
    await expectAsync(githubRoute({ route: 'repositories', method: 'GET', query: { search: 'p' } })).toBeRejectedWith(
      jasmine.objectContaining({ status: 400 }),
    );
  });

  it('historial: últimos commits; sin rama, los de la principal', async () => {
    const calls = network(() => ({
      body: [{ sha: 'abcdef1234', commit: { message: 'fix: x\ny', author: { name: 'Ana', date: 'D' } } }],
    }));
    const commits = await githubRoute({ route: 'commits', method: 'GET', query: { repositoryId: 'app' } });
    expect(commits).toEqual([{ id: 'abcdef12', author: 'Ana', date: 'D', message: 'fix: x' }]);
    expect(calls[0].url).toMatch(/repos\/mi-org\/app\/commits\?per_page=20$/);
  });

  it('lee archivos crudos de GitHub con número de línea', async () => {
    const calls = network(() => ({ body: 'linea uno\nlinea dos' }));
    const [file] = await githubRoute({
      route: 'files',
      method: 'POST',
      body: { repositoryId: 'pagos', branch: 'main', files: [{ path: '/src/a.ts' }] },
    });
    expect(calls[0].url).toBe('https://api.github.com/repos/mi-org/pagos/contents/src/a.ts?ref=main');
    expect(calls[0].init.headers!['Accept']).toBe('application/vnd.github.raw');
    expect(file.content).toBe('1| linea uno\n2| linea dos\n');
  });

  it('la segunda vez pregunta si cambió (ETag) y con 304 usa lo ya leído, sin mezclar usuarios', async () => {
    const calls = network((_url, init) =>
      init.headers!['If-None-Match'] === '"v1"'
        ? { status: 304 }
        : { headers: { etag: '"v1"' }, body: [{ name: 'feature/etag', commit: { sha: 'abc' } }] },
    );
    const branches = (token: string) =>
      githubRoute({ route: 'branches', method: 'GET', query: { repositoryId: 'repo-etag' }, token });
    const first = await branches('token-a');
    expect(await branches('token-a')).toEqual(first);
    await branches('token-b');
    expect(calls.map((call) => call.init.headers!['If-None-Match'] || '')).toEqual(['', '"v1"', '']);
  });

  it('un archivo de un commit fijo se lee una sola vez; el de una rama se vuelve a preguntar', async () => {
    const calls = network((_url, init) =>
      init.headers!['If-None-Match'] ? { status: 304 } : { headers: { etag: '"f1"' }, body: 'linea uno' },
    );
    const read = async (version: Record<string, string>) =>
      (
        await githubRoute({
          route: 'files',
          method: 'POST',
          token: 'token-fijo',
          body: { repositoryId: 'repo-fijo', files: [{ path: 'src/a.ts' }], ...version },
        })
      )[0].content;
    const commit = 'a'.repeat(40);
    expect(await read({ commit })).toBe('1| linea uno\n');
    expect(await read({ commit })).toBe('1| linea uno\n');
    expect(calls.length).toBe(1);
    await read({ branch: 'main' });
    expect(await read({ branch: 'main' })).toBe('1| linea uno\n');
    expect(calls.length).toBe(3);
  });

  it('lee de la copia del repo cuando ya está descargada, sin consultar GitHub', async () => {
    const calls = network(() => ({ body: 'de la red' }));
    const files = new Map([['/src/a.ts', 'de la copia']]);
    const snapshots = { peek: () => files, getSnapshot: async () => files };
    const [file] = await githubRoute({
      route: 'files',
      method: 'POST',
      body: { repositoryId: 'pagos', branch: 'main', files: [{ path: 'src/a.ts' }] },
      services: { snapshots },
    });
    expect(file.content).toBe('1| de la copia\n');
    expect(calls.length).toBe(0);
  });

  it('search busca en la copia del repo', async () => {
    const files = new Map([
      ['/src/a.ts', 'uno\nconst total = calcularPago();'],
      ['/src/b.ts', 'nada'],
    ]);
    const result = await githubRoute({
      route: 'search',
      method: 'POST',
      body: { repositoryId: 'pagos', branch: 'main', terms: ['calcularpago'] },
      services: { snapshots: { peek: () => null, getSnapshot: async () => files } },
    });
    expect(result).toEqual({
      searchedFiles: 2,
      matches: [{ path: '/src/a.ts', line: 2, text: 'const total = calcularPago();' }],
    });
  });

  it('errores de permisos: token inválido, SSO, sin permiso, límite de consultas y recurso inexistente', async () => {
    const cases: [FakeReply, number, string][] = [
      [{ status: 401, body: {} }, 401, 'Token de GitHub inválido, vencido o revocado.'],
      [{ status: 403, body: { message: 'Resource protected by organization SAML enforcement.' } }, 403, 'SSO'],
      [{ status: 403, body: { message: 'Forbidden' } }, 403, 'no tiene permiso para leer este repositorio'],
      [
        {
          status: 403,
          body: { message: 'API rate limit exceeded' },
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' },
        },
        429,
        'límite de consultas de GitHub',
      ],
      [{ status: 404, body: {} }, 404, 'No se encontró el recurso en GitHub'],
      [{ status: 500, body: {} }, 502, 'No fue posible consultar GitHub en este momento.'],
    ];
    for (const [reply, status, message] of cases) {
      network(() => reply);
      await expectAsync(
        githubRoute({ route: 'branches', method: 'GET', query: { repositoryId: 'pagos' } }),
      ).toBeRejectedWith(jasmine.objectContaining({ status, message: jasmine.stringContaining(message) }));
    }
  });

  it('el límite de consultas indica cuándo se libera', async () => {
    network(() => ({ status: 429, body: {}, headers: { 'x-ratelimit-reset': '1700000000' } }));
    await expectAsync(
      githubRoute({ route: 'branches', method: 'GET', query: { repositoryId: 'pagos' } }),
    ).toBeRejectedWith(jasmine.objectContaining({ status: 429, resetAt: 1700000000 * 1000 }));
  });

  it('dice a qué hora se libera el cupo; si solo es un freno por velocidad, pide esperar unos minutos', async () => {
    const message = async (headers: Record<string, string>) => {
      network(() => ({ status: 403, body: { message: 'You have exceeded a secondary rate limit' }, headers }));
      return githubRoute({ route: 'branches', method: 'GET', query: { repositoryId: 'pagos' } }).catch(
        (error: Error) => error.message,
      );
    };
    const reset = { 'x-ratelimit-reset': '1700000000' };
    expect(await message({ ...reset, 'x-ratelimit-remaining': '0' })).toMatch(
      /Se libera hacia las 0?5:13.*hora de Colombia/,
    );
    expect(await message({ ...reset, 'x-ratelimit-remaining': '4200' })).toContain('Se libera en unos minutos.');
  });

  it('un archivo que no se pudo leer no se muestra como un diff vacío o borrado', async () => {
    const diff = (reply: FakeReply) => {
      network((url) => (url.includes(`ref=${'a'.repeat(40)}`) ? { body: 'uno' } : reply));
      return githubRoute({
        route: 'file-diff',
        method: 'POST',
        body: {
          project: 'mi-org',
          repositoryId: 'pagos',
          path: '/src/Pago.java',
          changeType: 'edit',
          baseCommit: 'a'.repeat(40),
          targetCommit: 'b'.repeat(40),
        },
      });
    };
    await expectAsync(diff({ status: 429, body: {} })).toBeRejectedWith(jasmine.objectContaining({ status: 429 }));
    await expectAsync(diff({ status: 500, body: {} })).toBeRejectedWith(jasmine.objectContaining({ status: 502 }));
    expect((await diff({ status: 404, body: {} })).removed).toBe(1);
  });

  it('sin el índice de código, las rutas del índice responden que no está disponible', async () => {
    const calls = network(() => ({ body: {} }));
    await expectAsync(
      githubRoute({ route: 'index/refresh', method: 'POST', body: { repo: 'pagos' }, db: {} }),
    ).toBeRejectedWith(jasmine.objectContaining({ status: 500, message: 'El índice no está disponible.' }));
    expect(calls.length).toBe(0);
  });
});
