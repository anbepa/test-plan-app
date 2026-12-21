import {
  DevopsError,
  buildWiql,
  htmlToText,
  routeDevops,
  type DevopsEnv,
  type FetchResponse,
} from '../../../../api/integrations/azure-devops/_devops';

type Route = (url: string, init: { method: string; body?: string }) => { status?: number; body: unknown };

/** `fetch` simulado: registra las llamadas y responde según la URL. */
function env(route: Route, extra: Partial<DevopsEnv> = {}) {
  const calls: { url: string; method: string; body?: string; auth: string }[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body, auth: init.headers['Authorization'] });
    const { status = 200, body } = route(url, init);
    return { ok: status < 400, status, json: async () => body } as FetchResponse;
  };
  return { calls, env: { organization: 'mi org', authorization: 'Basic X', fetch, ...extra } as DevopsEnv };
}

const get = (segments: string[], query: Record<string, string> = {}) => ({ method: 'GET', segments, query });

describe('Backend devops/[...path] · lecturas de Azure DevOps', () => {
  it('search work items: WIQL con valores escapados y luego el lote de campos', async () => {
    const { calls, env: e } = env((url) =>
      url.includes('/wiql')
        ? { body: { workItems: [{ id: 11 }, { id: 12 }] } }
        : {
            body: {
              value: [
                {
                  id: 11,
                  fields: {
                    'System.Title': 'A',
                    'System.WorkItemType': 'Bug',
                    'System.State': 'New',
                    'System.AssignedTo': { displayName: 'Ana' },
                  },
                },
              ],
            },
          },
    );
    const result = (await routeDevops(get(['work-items'], { text: "O'Brien", top: '5' }), e)) as { items: unknown[] };
    expect(calls[0].url).toBe('https://dev.azure.com/mi%20org/_apis/wit/wiql?$top=5&api-version=7.1');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body!).query).toContain("[System.Title] CONTAINS 'O''Brien'");
    expect(calls[1].url).toContain('/_apis/wit/workitems?ids=11,12&fields=');
    expect(calls.every((c) => c.auth === 'Basic X')).toBeTrue();
    expect(result.items).toEqual([jasmine.objectContaining({ id: 11, title: 'A', assignedTo: 'Ana' })]);
  });

  it('WIQL: un texto numérico busca por id; sin filtros es un error 400', () => {
    expect(buildWiql({ text: '8104789' })).toContain('[System.Id] = 8104789');
    expect(() => buildWiql({})).toThrowError(DevopsError);
  });

  it('get work item: relaciones legibles y HTML pasado a texto', async () => {
    const { env: e } = env(() => ({
      body: {
        id: 7,
        fields: { 'System.Title': 'HU', 'System.Description': '<p>Hola&nbsp;<b>mundo</b></p><ul><li>uno</li></ul>' },
        relations: [{ rel: 'Hyperlink', url: 'https://link', attributes: { comment: 'Plan' } }],
      },
    }));
    const item = (await routeDevops(get(['work-items', '7']), e)) as { description: string; relations: unknown[] };
    expect(item.description).toBe('Hola mundo\n- uno');
    expect(item.relations).toEqual([{ rel: 'Link', url: 'https://link', name: 'Plan' }]);
  });

  it('rechaza ids no numéricos y rutas desconocidas sin llamar a Azure', async () => {
    const { calls, env: e } = env(() => ({ body: {} }));
    await expectAsync(routeDevops(get(['work-items', '1;DROP']), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 400 }),
    );
    await expectAsync(routeDevops(get(['https:', 'evil.com']), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 404 }),
    );
    await expectAsync(routeDevops({ method: 'POST', segments: ['work-items'], query: {} }, e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 405 }),
    );
    expect(calls.length).toBe(0);
  });

  it('test plans: usa el único proyecto de la organización y filtra por nombre', async () => {
    const { calls, env: e } = env((url) =>
      url.includes('/_apis/projects')
        ? { body: { value: [{ name: 'Canales' }] } }
        : {
            body: {
              value: [
                { id: 1, name: 'Plan 8104789' },
                { id: 2, name: 'Otro' },
              ],
            },
          },
    );
    const result = (await routeDevops(get(['test-plans'], { name: '8104789' }), e)) as { plans: { id: number }[] };
    expect(calls[1].url).toBe('https://dev.azure.com/mi%20org/Canales/_apis/testplan/plans?api-version=7.1');
    expect(result.plans.map((p) => p.id)).toEqual([1]);
  });

  it('test plans: con varios proyectos pide indicar cuál', async () => {
    const { env: e } = env(() => ({ body: { value: [{ name: 'A' }, { name: 'B' }] } }));
    await expectAsync(routeDevops(get(['test-plans']), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 400, message: jasmine.stringContaining('Disponibles: A, B') }),
    );
  });

  it('get test plan: suites con sus casos; proyecto inválido rechazado', async () => {
    const { calls, env: e } = env((url) => {
      if (url.includes('/TestCase')) return { body: { value: [{ workItem: { id: 9, name: 'CP1' } }] } };
      if (url.includes('/suites')) return { body: { value: [{ id: 4, name: 'Raíz' }] } };
      return { body: { id: 3, name: 'Plan', owner: { displayName: 'Ana' } } };
    });
    const plan = (await routeDevops(get(['test-plans', '3'], { project: 'Canales' }), e)) as {
      owner: string;
      suites: { testCases: unknown[] }[];
    };
    expect(plan.owner).toBe('Ana');
    expect(plan.suites[0].testCases).toEqual([{ id: 9, title: 'CP1' }]);
    expect(calls.some((c) => c.url.includes('/Canales/_apis/testplan/Plans/3/Suites/4/TestCase'))).toBeTrue();
    await expectAsync(routeDevops(get(['test-plans', '3'], { project: '../x?y' }), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 400 }),
    );
  });

  it('un 401 de Azure se marca como rechazo del PAT (lo maneja el handler)', async () => {
    const { env: e } = env(() => ({ status: 401, body: {} }));
    await expectAsync(routeDevops(get(['work-items', '7']), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 424, azureStatus: 401 }),
    );
  });

  it('recorta textos largos', () => {
    expect(htmlToText('x'.repeat(5000)).endsWith('…[recortado]')).toBeTrue();
  });
});
