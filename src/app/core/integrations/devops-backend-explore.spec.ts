import { routeDevops, type DevopsEnv, type FetchResponse } from '../../../../api/integrations/azure-devops/_devops';
import { apiUrl, validWiql } from '../../../../api/integrations/azure-devops/_devops-explore';

type Route = (url: string) => { status?: number; body: unknown };

function env(route: Route) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body });
    const { status = 200, body } = route(url);
    return { ok: status < 400, status, json: async () => body } as FetchResponse;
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
    expect(calls[0].url).toContain('/_apis/wit/wiql?$top=5');
    expect(result.items[0]).toEqual(jasmine.objectContaining({ id: 7, title: 'Bug' }));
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

  it('GET builds?definitionId lista las últimas ejecuciones', async () => {
    const { calls, env: e2 } = env(() => ({ body: { value: [{ id: 1, result: 'succeeded' }] } }));
    await routeDevops(get(['builds'], { definitionId: '42', branch: 'main' }), e2);
    expect(calls[0].url).toContain('definitions=42');
    expect(calls[0].url).toContain('branchName=refs%2Fheads%2Fmain');
  });
});
