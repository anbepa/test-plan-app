import {
  readTwice,
  routeDevops,
  type DevopsEnv,
  type FetchResponse,
} from '../../../../../api/integrations/azure-devops/_devops';
import {
  apiUrl,
  matchPaths,
  prefixSearch,
  textOperators,
  pathOperators,
  huTitleKey,
  planScopeFor,
  logDigest,
  logHighlights,
  logLines,
  validWiql,
} from '../../../../../api/integrations/azure-devops/_devops-explore';

type Route = (url: string) => { status?: number; body: unknown };

function env(route: Route) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body });
    const { status = 200, body } = route(url);
    return {
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    } as FetchResponse;
  };
  const e: DevopsEnv = { organization: 'org', defaultProject: 'Proyecto', authorization: 'Basic X', fetch };
  return { calls, env: e };
}

const get = (segments: string[], query: Record<string, string> = {}) => ({ method: 'GET', segments, query });

describe('Backend devops · lecturas generales (Fase 5)', () => {
  const e = env(() => ({ body: {} })).env;

  it('apiUrl acepta rutas relativas y URLs de la organización', () => {
    expect(apiUrl(e, 'Proyecto/_apis/build/builds/5')).toBe('https://dev.azure.com/org/Proyecto/_apis/build/builds/5');
    expect(apiUrl(e, 'https://dev.azure.com/org/Proyecto/_apis/wit/workitems/1?$expand=all')).toBe(
      'https://dev.azure.com/org/Proyecto/_apis/wit/workitems/1?$expand=all',
    );
    expect(apiUrl(e, 'https://org.visualstudio.com/P/_apis/git/repositories')).toBe(
      'https://dev.azure.com/org/P/_apis/git/repositories',
    );
  });

  it('apiUrl rechaza otro host u organización, rutas sin _apis, ".." y APIs de credenciales', () => {
    const status = (raw: string) => {
      try {
        apiUrl(e, raw);
        return 200;
      } catch (error: unknown) {
        return (error as { status: number }).status;
      }
    };
    expect(status('https://evil.com/org/_apis/projects')).toBe(400);
    expect(status('https://dev.azure.com/otra/_apis/projects')).toBe(400);
    expect(status('Proyecto/_build/results?buildId=1')).toBe(400);
    expect(status('Proyecto/_apis/../../x/_apis/projects')).toBe(400);
    expect(status('Proyecto/_apis/serviceendpoint/endpoints')).toBe(403);
    expect(status('_apis/distributedtask/securefiles')).toBe(403);
    expect(status('')).toBe(400);
  });

  it('GET api lee con el PAT solo de la organización y no duplica api-version', async () => {
    const { calls, env: e2 } = env(() => ({ body: { count: 1 } }));
    const result = await routeDevops(get(['api'], { route: 'Proyecto/_apis/build/definitions?api-version=7.0' }), e2);
    expect(result).toEqual({ data: { count: 1 } });
    expect(calls[0].url).toBe('https://dev.azure.com/org/Proyecto/_apis/build/definitions?api-version=7.0');
    expect(calls[0].method).toBe('GET');
  });

  it('WIQL: solo SELECT', async () => {
    expect(() => validWiql('DELETE FROM WorkItems')).toThrow();
    expect(validWiql(" select [System.Id] from WorkItems where [System.State] = 'Active' ")).toContain('select');
    const { calls, env: e2 } = env((url) =>
      url.includes('/wiql')
        ? { body: { workItems: [{ id: 7 }] } }
        : { body: { value: [{ id: 7, fields: { 'System.Title': 'Bug' } }] } },
    );
    const result = (await routeDevops(
      { method: 'POST', segments: ['wiql'], query: {}, body: { query: 'SELECT [System.Id] FROM WorkItems', top: 5 } },
      e2,
    )) as { items: { id: number; title: string }[] };
    expect(calls[0].url).toBe('https://dev.azure.com/org/_apis/wit/wiql?api-version=7.1');
    expect(result.items[0]).toEqual(jasmine.objectContaining({ id: 7, title: 'Bug' }));
  });

  const wiqlPost = (query: string, top = 20) => ({
    method: 'POST',
    segments: ['wiql'],
    query: {},
    body: { query, top },
  });
  type Counted = { items: unknown[]; total?: number; byState?: Record<string, number>; note?: string };

  it('WIQL: cuenta todos los resultados y por estado aunque solo liste los primeros', async () => {
    const ids = Array.from({ length: 143 }, (_, i) => i + 1);
    const { env: e2 } = env((url) => {
      if (url.includes('/wiql')) return { body: { workItems: ids.map((id) => ({ id })) } };
      const asked = (/ids=([\d,]+)/.exec(url)?.[1] ?? '').split(',').map(Number);
      return {
        body: { value: asked.map((id) => ({ id, fields: { 'System.State': id <= 100 ? 'Closed' : 'Resolved' } })) },
      };
    });
    const result = (await routeDevops(wiqlPost('SELECT [System.Id] FROM WorkItems', 25), e2)) as Counted;
    expect(result.items.length).toBe(25);
    expect(result.total).toBe(143);
    expect(result.byState).toEqual({ Closed: 100, Resolved: 43 });
  });

  it('WIQL: con más de 20.000 resultados lista los primeros y no inventa un total', async () => {
    const { env: e2 } = env((url) => {
      if (url.includes('/wiql') && !url.includes('$top'))
        return { status: 400, body: { message: 'VS402337: The number of work items returned exceeds the size limit' } };
      if (url.includes('/wiql')) return { body: { workItems: [{ id: 1 }] } };
      return { body: { value: [{ id: 1, fields: { 'System.State': 'New' } }] } };
    });
    const result = (await routeDevops(wiqlPost('SELECT [System.Id] FROM WorkItems'), e2)) as Counted;
    expect(result.items.length).toBe(1);
    expect(result.total).toBeUndefined();
    expect(result.byState).toBeUndefined();
    expect(result.note).toContain('20.000');
  });

  const AREA = 'Proyecto\\Productos\\EVC\\EQU0903 - BRAINSTORM';
  const pathEnv = (areas: string[]) =>
    env((url) => {
      if (url.includes('/_apis/projects')) return { body: { value: [{ name: 'Proyecto' }] } };
      if (url.includes('classificationnodes')) {
        const team = (name: string) => ({ name, children: areas.map((a) => ({ name: a })) });
        return { body: { name: 'Proyecto', children: [{ name: 'Productos', children: [team('EVC')] }] } };
      }
      if (url.includes('/wiql')) return { body: { workItems: [{ id: 1 }] } };
      return { body: { value: [{ id: 1, fields: {} }] } };
    });

  it('WIQL: completa el área escrita por su nombre corto y avisa la ruta usada', async () => {
    const { calls, env: e2 } = pathEnv(['EQU0903 - BRAINSTORM']);
    const ok = e2.fetch;
    e2.fetch = async (url, init) => {
      const query = init.body ? (JSON.parse(init.body).query as string) : '';
      const response = await ok(url, init);
      if (!url.includes('/wiql') || query.includes(AREA)) return response;
      const body = { message: 'TF51011: The specified area path does not exist.' };
      return { ok: false, status: 400, json: async () => body };
    };
    const result = (await routeDevops(
      wiqlPost("SELECT [System.Id] FROM WorkItems WHERE [System.AreaPath] UNDER 'EQU0903 - BRAINSTORM'"),
      e2,
    )) as Counted;
    expect(result.total).toBe(1);
    expect(result.note).toContain(AREA);
    expect(calls.filter((c) => c.url.includes('/wiql')).length).toBe(2);
  });

  it('matchPaths: ruta exacta, final de la ruta y proyecto sin niveles intermedios; todas si hay varias', () => {
    const paths = ['P', 'P\\2025\\Sprint 260', 'P\\2026\\Sprint 260', 'P\\2026\\Sprint 261', AREA];
    expect(matchPaths(paths, 'sprint 261')).toEqual(['P\\2026\\Sprint 261']);
    expect(matchPaths(paths, 'P\\Sprint 261')).toEqual(['P\\2026\\Sprint 261']);
    expect(matchPaths(paths, '2026\\Sprint 260')).toEqual(['P\\2026\\Sprint 260']);
    expect(matchPaths(paths, 'Sprint 260').length).toBe(2);
    expect(matchPaths(paths, 'print 261')).toEqual([]);
    expect(matchPaths(paths, 'No existe')).toEqual([]);
  });

  it('pathOperators cambia CONTAINS por UNDER solo en área e iteración', () => {
    expect(pathOperators("[System.AreaPath] CONTAINS 'X' AND [System.Title] CONTAINS 'Y'")).toBe(
      "[System.AreaPath] UNDER 'X' AND [System.Title] CONTAINS 'Y'",
    );
  });

  it('los textos se buscan con el índice de palabras (CONTAINS recorre todo y no alcanza a responder)', () => {
    expect(textOperators("[System.Title] CONTAINS 'a' OR [System.Tags] CONTAINS 'b'")).toBe(
      "[System.Title] CONTAINS WORDS 'a' OR [System.Tags] CONTAINS 'b'",
    );
    expect(textOperators("[System.Title] NOT CONTAINS WORDS 'a'")).toBe("[System.Title] NOT CONTAINS WORDS 'a'");
    expect(prefixSearch("[System.Title] CONTAINS WORDS 'd''oro masiv' AND [System.State] = 'New'")).toBe(
      "[System.Title] CONTAINS WORDS 'd''oro masiv*' AND [System.State] = 'New'",
    );
    expect(prefixSearch("[System.Title] NOT CONTAINS WORDS 'a'")).toBe("[System.Title] NOT CONTAINS WORDS 'a'");
  });

  it('WIQL: si no hay palabras completas prueba por el comienzo; si tampoco, explica cómo busca Azure', async () => {
    const queries: string[] = [];
    const search = (hit: string) => {
      const { env: e2 } = env((url) =>
        url.includes('/wiql') ? { body: { workItems: [] } } : { body: { value: [{ id: 7, fields: {} }] } },
      );
      const fetch = e2.fetch;
      e2.fetch = async (url, init) => {
        const query = url.includes('/wiql') ? (JSON.parse(init.body!).query as string) : '';
        if (query) queries.push(query);
        const found = query.includes(hit);
        return found
          ? ({ ok: true, status: 200, json: async () => ({ workItems: [{ id: 7 }] }) } as FetchResponse)
          : fetch(url, init);
      };
      return routeDevops(wiqlPost("SELECT [System.Id] FROM WorkItems WHERE [System.Title] CONTAINS 'mante'"), e2);
    };
    expect(((await search("'mante*'")) as Counted).total).toBe(1);
    expect(queries.map((q) => q.split('CONTAINS WORDS ')[1])).toEqual(["'mante'", "'mante*'"]);
    const none = (await search('nada')) as Counted;
    expect(none.total).toBe(0);
    expect(none.note).toContain('distingue las tildes');
  });

  it('comentarios: agrega el proyecto del work item y repite en versión preliminar', async () => {
    const { calls, env: e2 } = env((url) => {
      if (url.includes('fields=System.TeamProject'))
        return { body: { fields: { 'System.TeamProject': 'Mi Proyecto' } } };
      return url.includes('-preview')
        ? { body: { totalCount: 1 } }
        : { status: 400, body: { message: 'The -preview flag must be supplied in the api-version' } };
    });
    const result = await routeDevops(get(['api'], { route: '_apis/wit/workItems/7/comments' }), e2);
    expect(result).toEqual({ data: { totalCount: 1 } });
    expect(calls[calls.length - 1].url).toBe(
      'https://dev.azure.com/org/Mi%20Proyecto/_apis/wit/workItems/7/comments?api-version=7.1-preview',
    );
  });

  it('una lectura colgada se pide otra vez sin esperar a que venza, y gana la primera que responda', async () => {
    const ok = (id: number) => ({ ok: true, status: 200, json: async () => ({ id }) }) as FetchResponse;
    const replies = [new Promise<FetchResponse>(() => undefined), Promise.resolve(ok(2))];
    const once = jasmine.createSpy('once').and.callFake(() => replies[once.calls.count() - 1]);
    expect(await (await readTwice(once, 5)).json()).toEqual({ id: 2 });
    expect(once).toHaveBeenCalledTimes(2);

    const fast = jasmine.createSpy('fast').and.resolveTo(ok(1));
    await readTwice(fast, 5);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(fast).toHaveBeenCalledTimes(1);
  });

  it('una lectura que falla se repite una vez; una escritura no se repite', async () => {
    let failures = 1;
    const { calls, env: e2 } = env(() => (failures-- > 0 ? { status: 503, body: {} } : { body: { count: 1 } }));
    expect(await routeDevops(get(['api'], { route: 'P/_apis/git/repositories' }), e2)).toEqual({ data: { count: 1 } });
    expect(calls.length).toBe(2);
    failures = 9;
    calls.length = 0;
    const write = {
      method: 'PATCH',
      segments: ['work-items', '7'],
      query: {},
      body: { fields: { 'System.Title': 'x' } },
    };
    await expectAsync(routeDevops(write, e2)).toBeRejected();
    expect(calls.filter((c) => c.method !== 'GET').length).toBeLessThanOrEqual(1);
  });

  it('GET builds/{id}: resume la ejecución, los pasos fallidos con errores y el final del log', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `linea ${i + 1}`);
    const { calls, env: e2 } = env((url) => {
      if (url.includes('/timeline')) {
        return {
          body: {
            records: [
              { id: 's', type: 'Stage', name: 'E2E', result: 'failed', order: 1 },
              { id: 'j', type: 'Job', name: 'Serenity', order: 1 },
              {
                id: 't1',
                parentId: 'j',
                type: 'Task',
                name: 'Maven test',
                result: 'failed',
                order: 2,
                errorCount: 1,
                issues: [{ type: 'error', message: 'Tests failed: 3' }],
                log: { id: 9 },
              },
              { id: 't2', parentId: 'j', type: 'Task', name: 'Checkout', result: 'succeeded', order: 1 },
            ],
          },
        };
      }
      if (url.includes('/logs/9')) return { body: { value: lines } };
      return {
        body: {
          id: 55,
          buildNumber: '20261218.1',
          status: 'completed',
          result: 'failed',
          definition: { id: 3, name: 'QA-E2E' },
        },
      };
    });
    const result = (await routeDevops(get(['builds', '55']), e2)) as {
      build: { result: string; pipeline: { name: string } };
      stages: unknown[];
      failedSteps: { name: string; job: string; errors: string[]; logTail: string }[];
    };
    expect(calls.every((c) => c.method === 'GET')).toBeTrue();
    expect(result.build.result).toBe('failed');
    expect(result.build.pipeline.name).toBe('QA-E2E');
    expect(result.stages).toEqual([{ name: 'E2E', state: undefined, result: 'failed' }]);
    expect(result.failedSteps.length).toBe(1);
    expect(result.failedSteps[0]).toEqual(
      jasmine.objectContaining({ name: 'Maven test', job: 'Serenity', errors: ['Tests failed: 3'] }),
    );
    expect(result.failedSteps[0].logTail.split('\n').length).toBe(150);
    expect(result.failedSteps[0].logTail.endsWith('linea 200')).toBeTrue();
  });

  it('un build que no arrancó por un pipeline inválido dice la causa aunque no tenga pasos (204)', async () => {
    const { env: x } = env((url) =>
      url.includes('/timeline') || url.includes('/logs')
        ? { status: 204, body: undefined }
        : {
            body: {
              id: 5,
              status: 'completed',
              result: 'failed',
              validationResults: [{ result: 'error', message: 'The pipeline is not valid. Job E2E: falta un paso.' }],
            },
          },
    );
    const run = (await routeDevops(get(['builds', '5']), x)) as { validationErrors: string[]; failedSteps: unknown[] };
    expect(run.validationErrors).toEqual(['The pipeline is not valid. Job E2E: falta un paso.']);
    expect(run.failedSteps).toEqual([]);
  });

  it('un PAT vencido (203 con la página de inicio de sesión) se marca como rechazado, y lo que no es JSON se explica', async () => {
    const expired = env(() => ({ status: 203, body: '<html>' })).env;
    await expectAsync(routeDevops(get(['work-items', '5']), expired)).toBeRejectedWith(
      jasmine.objectContaining({ status: 424 }),
    );
    const html = env(() => ({ body: {} })).env;
    const page = { ok: true, status: 200, json: () => Promise.reject(new SyntaxError('<')), text: async () => '<' };
    html.fetch = async () => page as unknown as FetchResponse;
    await expectAsync(routeDevops(get(['work-items', '5']), html)).toBeRejectedWith(
      jasmine.objectContaining({ status: 502 }),
    );
  });

  it('GET builds filtra por resultado, días y «los míos» como lo acepta Azure', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const { calls, env: x } = env((url) =>
      url.includes('connectionData') ? { body: { authenticatedUser: { id } } } : { body: { value: [] } },
    );
    await routeDevops(get(['builds'], { project: 'Uno', result: 'failed', days: '7', mine: 'true' }), x);
    const url = decodeURIComponent(calls.find((c) => c.url.includes('/build/builds'))!.url);
    expect(url).toContain('queryOrder=finishTimeDescending&statusFilter=completed&resultFilter=failed');
    expect(url).toContain(`requestedFor=${id}`);
    expect(url).toMatch(/minTime=\d{4}-\d\d-\d\dT/);
    await expectAsync(routeDevops(get(['builds'], { project: 'Uno', result: 'x&y' }), x)).toBeRejectedWith(
      jasmine.objectContaining({ status: 400 }),
    );
  });

  it('GET builds?definitionId lista las últimas ejecuciones', async () => {
    const { calls, env: e2 } = env(() => ({ body: { value: [{ id: 1, result: 'succeeded' }] } }));
    await routeDevops(get(['builds'], { definitionId: '42', branch: 'main' }), e2);
    expect(calls[0].url).toContain('definitions=42');
    expect(calls[0].url).toContain('branchName=refs%2Fheads%2Fmain');
  });

  it('apiUrl manda las APIs de Release al host vsrm y acepta URLs vsrm de la organización', () => {
    expect(apiUrl(e, 'P/_apis/release/releases?definitionId=4')).toBe(
      'https://vsrm.dev.azure.com/org/P/_apis/release/releases?definitionId=4',
    );
    expect(apiUrl(e, 'https://vsrm.dev.azure.com/org/P/_apis/release/definitions/4')).toBe(
      'https://vsrm.dev.azure.com/org/P/_apis/release/definitions/4',
    );
    expect(() => apiUrl(e, 'https://vsrm.dev.azure.com/otra/P/_apis/release/releases')).toThrow();
  });

  it('proyecto con tilde es válido', async () => {
    const { calls, env: e2 } = env(() => ({ body: { value: [] } }));
    await routeDevops(get(['builds'], { project: 'Vicepresidencia Servicios de Tecnología' }), e2);
    expect(calls[0].url).toContain('Vicepresidencia%20Servicios%20de%20Tecnolog%C3%ADa/_apis/build/builds');
  });

  it('GET releases/{id}: ambientes, tarea fallida del último intento, errores y final del log en texto', async () => {
    const log = Array.from({ length: 300 }, (_, i) => `l${i + 1}`).join('\r\n');
    const { calls, env: e2 } = env((url) => {
      if (url.includes('/logs')) return { body: log };
      return {
        body: {
          id: 901,
          name: 'Release-12',
          status: 'active',
          releaseDefinition: { id: 42727, name: 'SAF_MR_Test' },
          environments: [
            {
              id: 5,
              name: 'E2E',
              status: 'rejected',
              deploySteps: [
                {
                  attempt: 1,
                  releaseDeployPhases: [
                    { id: 1, deploymentJobs: [{ tasks: [{ id: 3, name: 'Viejo', status: 'failed' }] }] },
                  ],
                },
                {
                  attempt: 2,
                  releaseDeployPhases: [
                    {
                      id: 7,
                      name: 'Agent job',
                      deploymentJobs: [
                        {
                          job: { id: 1, name: 'Agent job' },
                          tasks: [
                            { id: 8, name: 'Checkout', status: 'succeeded' },
                            {
                              id: 9,
                              name: 'Serenity',
                              status: 'failed',
                              issues: [{ issueType: 'Error', message: 'exit code 1' }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      };
    });
    const result = (await routeDevops(get(['releases', '901'], { project: 'P' }), e2)) as {
      release: { pipeline: { id: number } };
      environments: { name: string; failed: boolean }[];
      failedSteps: { name: string; job: string; errors: string[]; logTail: string }[];
    };
    expect(calls[0].url).toBe('https://vsrm.dev.azure.com/org/P/_apis/release/releases/901?api-version=7.1');
    expect(calls.every((c) => c.method === 'GET')).toBeTrue();
    expect(result.release.pipeline.id).toBe(42727);
    expect(result.environments).toEqual([{ id: 5, name: 'E2E', status: 'rejected', failed: true } as never]);
    expect(result.failedSteps.map((s) => s.name)).toEqual(['Serenity']);
    expect(result.failedSteps[0].errors).toEqual(['exit code 1']);
    expect(calls.some((c) => c.url.includes('/environments/5/deployPhases/7/tasks/9/logs'))).toBeTrue();
    expect(result.failedSteps[0].logTail.split('\n').length).toBe(150);
  });

  describe('sin proyecto indicado y con varios en la organización', () => {
    const twoProjects = (route: Route) => {
      const { calls, env: e2 } = env((url) =>
        url.includes('/_apis/projects') ? { body: { value: [{ name: 'Uno' }, { name: 'Dos' }] } } : route(url),
      );
      return { calls, env: { ...e2, defaultProject: undefined } as DevopsEnv };
    };

    it('busca el pipeline en todos y responde con el proyecto que lo tiene', async () => {
      const { env: e2 } = twoProjects((url) => ({
        body: { value: url.includes('/Dos/') ? [{ id: 7, name: 'Release-7', environments: [] }] : [] },
      }));
      const result = (await routeDevops(get(['releases'], { definitionId: '42' }), e2)) as {
        project: string;
        releases: { id: number }[];
      };
      expect(result.project).toBe('Dos');
      expect(result.releases[0].id).toBe(7);
    });

    it('si ninguno lo tiene dice cuáles revisó; si uno falla no lo da por vacío', async () => {
      const empty = twoProjects(() => ({ body: { value: [] } }));
      expect(await routeDevops(get(['builds'], { definitionId: '42' }), empty.env)).toEqual({
        project: 'Uno, Dos',
        builds: [],
      });
      const broken = twoProjects((url) =>
        url.includes('/Uno/') ? { status: 500, body: {} } : { body: { value: [] } },
      );
      await expectAsync(routeDevops(get(['builds'], { definitionId: '42' }), broken.env)).toBeRejected();
    });

    it('una ejecución por id se encuentra aunque los demás proyectos respondan 404', async () => {
      const { env: e2 } = twoProjects((url) =>
        url.includes('/Dos/') ? { body: { id: 55, records: [] } } : { status: 404, body: {} },
      );
      expect(((await routeDevops(get(['builds', '55']), e2)) as { project: string }).project).toBe('Dos');
    });

    it('sin pipeline lista lo más reciente de todos los proyectos, y cada ejecución dice de cuál es', async () => {
      const { env: e2 } = twoProjects((url) => ({
        body: {
          value: url.includes('/Uno/')
            ? [
                { id: 1, startTime: '2026-12-01T00:00:00Z', createdOn: '2026-12-01T00:00:00Z' },
                { id: 2, startTime: '2026-11-01T00:00:00Z', createdOn: '2026-11-01T00:00:00Z' },
              ]
            : [{ id: 3, startTime: '2026-12-20T00:00:00Z', createdOn: '2026-12-20T00:00:00Z' }],
        },
      }));
      type Runs = { project: string; builds: { id: number; project: string }[]; releases: { id: number }[] };
      const { project, builds } = (await routeDevops(get(['builds'], { top: '2' }), e2)) as Runs;
      expect(project).toBe('Uno, Dos');
      expect(builds.map((b) => [b.id, b.project])).toEqual([
        [3, 'Dos'],
        [1, 'Uno'],
      ]);
      const { releases } = (await routeDevops(get(['releases']), e2)) as Runs;
      expect(releases.map((r) => r.id)).toEqual([3, 1, 2]);
    });

    it('el log de un release se busca en todos los proyectos; si no llega de ninguno, es un error', async () => {
      const query = { environmentId: '1', phaseId: '2', taskId: '3', grep: 'warning' };
      const { env: e2 } = twoProjects((url) =>
        url.includes('/Dos/') ? { body: 'ok\nwarning: algo' } : { status: 404, body: '' },
      );
      const log = (await routeDevops(get(['releases', '9', 'log'], query), e2)) as { project: string; text: string };
      expect(log.project).toBe('Dos');
      expect(log.text).toContain('warning: algo');
      const none = twoProjects(() => ({ status: 404, body: '' })).env;
      await expectAsync(routeDevops(get(['releases', '9', 'log'], query), none)).toBeRejectedWithError(
        /no entregó el log/,
      );
    });

    it('si un proyecto no responde, la lista dice cuál falta', async () => {
      const { env: e2 } = twoProjects((url) =>
        url.includes('/Uno/') ? { status: 503, body: {} } : { body: { value: [{ id: 3 }] } },
      );
      expect(await routeDevops(get(['builds']), e2)).toEqual(jasmine.objectContaining({ unavailable: ['Uno'] }));
    });
  });

  it('GET releases?definitionId lista los últimos releases con sus ambientes', async () => {
    const { calls, env: e2 } = env(() => ({
      body: { value: [{ id: 1, environments: [{ name: 'E2E', status: 'succeeded' }] }] },
    }));
    const result = (await routeDevops(get(['releases'], { definitionId: '42727', project: 'P' }), e2)) as {
      releases: { environments: unknown[] }[];
    };
    expect(calls[0].url).toContain(
      'vsrm.dev.azure.com/org/P/_apis/release/releases?$top=5&$expand=environments&definitionId=42727',
    );
    expect(result.releases[0].environments).toEqual([{ name: 'E2E', status: 'succeeded' }]);
  });

  const gradleLog = [
    '2026-12-18T10:00:00.0000000Z Starting: Gradle',
    ...Array.from({ length: 400 }, (_, i) => `2026-12-18T10:00:01.0000000Z > Task :compile${i}`),
    '2026-12-18T10:01:00.0000000Z > Task :test FAILED',
    '2026-12-18T10:01:00.0000000Z ',
    '2026-12-18T10:01:00.0000000Z 12 tests completed, 3 failed',
    '2026-12-18T10:01:00.0000000Z FAILURE: Build failed with an exception.',
    '2026-12-18T10:01:00.0000000Z * What went wrong:',
    "2026-12-18T10:01:00.0000000Z Execution failed for task ':test'.",
    '2026-12-18T10:01:00.0000000Z > There were failing tests. See the report at: build/reports/tests/test/index.html',
    ...Array.from({ length: 300 }, (_, i) => `2026-12-18T10:02:00.0000000Z subiendo artefacto ${i}`),
    "2026-12-18T10:03:00.0000000Z ##[error]Error: The process '/gradlew' failed with exit code 1",
  ].join('\r\n');

  it('logHighlights encuentra la causa de Gradle aunque esté lejos del final y quita las marcas de tiempo', () => {
    const digest = logDigest(gradleLog);
    expect(digest.logLines).toBe(709);
    expect(digest.logHighlights).toContain('> Task :test FAILED');
    expect(digest.logHighlights).toContain('12 tests completed, 3 failed');
    expect(digest.logHighlights).toContain('* What went wrong:');
    expect(digest.logHighlights).toContain('##[error]');
    expect(digest.logHighlights).not.toContain('2026-12-18T');
    expect(digest.logHighlights).toMatch(/— líneas 400-\d+ —/);
    expect(digest.logTail.split('\n').length).toBe(60);
    expect(digest.logTail).not.toContain('What went wrong');
  });

  it('logHighlights: sin errores devuelve vacío y el resumen guarda 150 líneas del final; con patrón busca ese texto', () => {
    const clean = Array.from({ length: 200 }, (_, i) => `ok ${i}`).join('\n');
    expect(logHighlights(logLines(clean))).toBe('');
    expect(logDigest(clean).logTail.split('\n').length).toBe(150);
    expect(logHighlights(logLines(clean), /ok 150$/)).toContain('ok 150');
  });

  it('GET releases/{id}?environmentId: solo ese ambiente, incluye tareas parcialmente exitosas e ids para leer el log', async () => {
    const { calls, env: e2 } = env((url) => {
      if (url.includes('/logs')) return { body: gradleLog };
      const env = (id: number, name: string, status: string) => ({
        id,
        name,
        status,
        deploySteps: [
          {
            attempt: 1,
            releaseDeployPhases: [
              {
                id: 70,
                name: 'Agent job',
                deploymentJobs: [{ tasks: [{ id: 9, name: `Gradle ${name}`, status: 'partiallySucceeded' }] }],
              },
            ],
          },
        ],
      });
      return {
        body: { id: 2673102, environments: [env(1, 'DEV', 'partiallySucceeded'), env(18506774, 'QA', 'rejected')] },
      };
    });
    const result = (await routeDevops(
      get(['releases', '2673102'], { project: 'P', environmentId: '18506774' }),
      e2,
    )) as {
      focusEnvironmentId: number;
      failedSteps: { name: string; environmentId: number; phaseId: number; taskId: number; logHighlights: string }[];
      tasks: unknown[];
    };
    expect(result.focusEnvironmentId).toBe(18506774);
    expect(result.failedSteps.map((s) => s.name)).toEqual(['Gradle QA']);
    expect(result.failedSteps[0]).toEqual(
      jasmine.objectContaining({ environmentId: 18506774, phaseId: 70, taskId: 9 }) as never,
    );
    expect(result.failedSteps[0].logHighlights).toContain('What went wrong');
    expect(result.tasks.length).toBe(1);
    expect(calls.filter((c) => c.url.includes('/logs')).length).toBe(1);
  });

  it('GET releases/{id}/log: busca con grep en todo el log o devuelve un rango numerado', async () => {
    const { calls, env: e2 } = env(() => ({ body: gradleLog }));
    const base = { project: 'P', environmentId: '5', phaseId: '7', taskId: '9' };
    const found = (await routeDevops(get(['releases', '901', 'log'], { ...base, grep: 'tests completed' }), e2)) as {
      totalLines: number;
      text: string;
    };
    expect(calls[0].url).toBe(
      'https://vsrm.dev.azure.com/org/P/_apis/release/releases/901/environments/5/deployPhases/7/tasks/9/logs?api-version=7.1',
    );
    expect(found.totalLines).toBe(709);
    expect(found.text).toContain('12 tests completed, 3 failed');
    expect(found.text).not.toContain('Task :compile10\n');
    const range = (await routeDevops(get(['releases', '901', 'log'], { ...base, start: '402', end: '404' }), e2)) as {
      text: string;
      range: number[];
    };
    expect(range.range).toEqual([402, 404]);
    expect(range.text.split('\n')).toEqual(['402: > Task :test FAILED', '403: ', '404: 12 tests completed, 3 failed']);
    const bad = (await routeDevops(get(['releases', '901', 'log'], { ...base, grep: '(sin cerrar' }), e2)) as {
      text: string;
    };
    expect(bad.text).toBe('Sin coincidencias.');
    await expectAsync(routeDevops(get(['releases', '901', 'log'], { project: 'P' }), e2)).toBeRejected();
  });
});

describe('Backend devops · planes de prueba (work items) de una HU', () => {
  const wi = (id: number) => `https://dev.azure.com/org/x/_apis/wit/workItems/${id}`;
  const planHtml =
    '<h2>1. ALCANCE</h2><p><strong>HU <a href="x">#7900264</a></strong></p><p>Carga masiva.</p>' +
    '<p><strong>HU <a href="x">#7952558</a></strong></p><p>Validaciones del archivo: estado Rechazado.</p><h2>2. Fuera de Alcance</h2>';

  it('busca por texto, épica y relacionados; marca el plan que nombra la HU y descarta lo que no es plan', async () => {
    const { calls, env: e2 } = env((url) => {
      if (url.includes('/workitems/7952558?'))
        return {
          body: {
            id: 7952558,
            fields: {
              'System.Title': 'MYC- Archivo de Error de validación de la carga masiva',
              'System.WorkItemType': 'User Story',
              'System.TeamProject': 'P',
            },
            relations: [
              { rel: 'System.LinkTypes.Hierarchy-Reverse', url: wi(7861798) },
              { rel: 'System.LinkTypes.Related', url: wi(8118561) },
            ],
          },
        };
      if (url.includes('/workitems/7861798?'))
        return {
          body: {
            id: 7861798,
            fields: { 'System.Title': 'HE03', 'System.WorkItemType': 'Epic' },
            relations: [7952558, 7900264, 8118561, 7695070].map((id) => ({
              rel: 'System.LinkTypes.Hierarchy-Forward',
              url: wi(id),
            })),
          },
        };
      if (url.includes('/wiql')) return { body: { workItems: [{ id: 8118561 }] } };
      if (url.includes('workitemsbatch'))
        return {
          body: {
            value: [
              {
                id: 8118561,
                fields: {
                  'System.WorkItemType': 'Plan Evidencia Pruebas',
                  'System.Title': 'TEST PLAN EVC00057_ 8104789 SPRINT 259',
                  'System.Description': planHtml,
                  'System.State': 'New',
                },
              },
              { id: 7900264, fields: { 'System.WorkItemType': 'User Story', 'System.Title': 'Otra HU' } },
              {
                id: 7695070,
                fields: {
                  'System.WorkItemType': 'Plan Evidencia Pruebas',
                  'System.Title': 'TEST PLAN viejo',
                  'System.Description': '<p>HU #7900264</p>',
                },
              },
            ],
          },
        };
      return { status: 404, body: {} };
    });
    const r = (await routeDevops(get(['work-items', '7952558', 'test-plans']), e2)) as {
      ancestors: { id: number; type: string; title: string }[];
      plans: { id: number; mentionsHu: boolean; reasons: string[]; scope?: string }[];
    };
    expect(r.ancestors).toEqual([{ id: 7861798, type: 'Epic', title: 'HE03' }]);
    expect(r.plans.map((p) => p.id)).toEqual([8118561, 7695070]);
    expect(r.plans[0].mentionsHu).toBeTrue();
    expect(r.plans[0].reasons).toEqual([
      'la descripción menciona la HU por id',
      'relacionado con la HU',
      'hijo de Epic 7861798',
    ]);
    expect(r.plans[0].scope).toContain('Validaciones del archivo');
    expect(r.plans[0].scope).not.toContain('Fuera de Alcance');
    expect(r.plans[1]).toEqual(
      jasmine.objectContaining({ mentionsHu: false, reasons: ['hijo de Epic 7861798'] }) as never,
    );
    const wiql = calls.filter((c) => c.url.includes('/wiql')).map((c) => JSON.parse(c.body || '{}').query as string);
    expect(wiql[0]).toContain("[System.WorkItemType] IN ('Plan Evidencia Pruebas', 'Test Plan')");
    expect(wiql[0]).toContain("[System.Description] CONTAINS WORDS '7952558'");
    expect(wiql[1]).toContain("CONTAINS WORDS 'Archivo de Error de validación de la carga'");
    expect(calls.filter((c) => c.method !== 'GET').every((c) => /wiql|workitemsbatch/.test(c.url))).toBeTrue();
  });

  it('huTitleKey quita el prefijo del equipo y planScopeFor corta en la siguiente HU', () => {
    expect(huTitleKey('MYC- Archivo de Error de validación')).toBe('archivo de error de validacion');
    expect(planScopeFor('HU #1\nuno\nHU #22\ndos', 22)).toBe('#22 dos');
    expect(planScopeFor('nada', 22)).toBeUndefined();
  });
});

describe('Backend devops · adjuntar archivo a un work item (Fase 6)', () => {
  const post = (body: Record<string, unknown>) => ({
    method: 'POST',
    segments: ['work-items', '42', 'attachments'],
    query: {},
    body,
  });

  it('sube el archivo y lo enlaza como AttachedFile', async () => {
    const { calls, env: e } = env((url) =>
      url.includes('/wit/attachments')
        ? { body: { url: 'https://dev.azure.com/org/_apis/wit/attachments/abc' } }
        : { body: { id: 42 } },
    );
    const result = await routeDevops(post({ fileName: 'captura 1.png', base64: 'aGVsbG8=', comment: 'CP1' }), e);
    expect(result).toEqual({ workItemId: 42, url: 'https://dev.azure.com/org/_apis/wit/attachments/abc' });
    expect(calls[0].url).toContain('/_apis/wit/attachments?fileName=captura%201.png');
    expect(calls[1].method).toBe('PATCH');
    expect(calls[1].body).toContain('AttachedFile');
  });

  it('rechaza nombres raros, contenido vacío y archivos de más de 3 MB', async () => {
    const { calls, env: e } = env(() => ({ body: {} }));
    const status = async (body: Record<string, unknown>) => {
      try {
        await routeDevops(post(body), e);
        return 200;
      } catch (error: unknown) {
        return (error as { status: number }).status;
      }
    };
    expect(await status({ fileName: '../x.png', base64: 'aGVsbG8=' })).toBe(400);
    expect(await status({ fileName: 'x.png', base64: '' })).toBe(400);
    const big = btoa('a'.repeat(3 * 1024 * 1024 + 3));
    expect(await status({ fileName: 'x.png', base64: big })).toBe(413);
    expect(calls.length).toBe(0);
  });
});
