import {
  DevopsError,
  buildWiql,
  htmlToText,
  routeDevops,
  type DevopsEnv,
  type FetchResponse,
} from '../../../../../api/integrations/azure-devops/_devops';
import { currentIterationQuery } from '../../../../../api/integrations/azure-devops/_devops-wiql';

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
    expect(calls[0].url).toBe('https://dev.azure.com/mi%20org/_apis/wit/wiql?api-version=7.1');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body!).query).toContain("[System.Title] CONTAINS WORDS 'O''Brien'");
    expect(calls[1].url).toContain('/_apis/wit/workitems?ids=11,12&fields=');
    expect(calls.every((c) => c.auth === 'Basic X')).toBeTrue();
    expect(result.items).toEqual([jasmine.objectContaining({ id: 11, title: 'A', assignedTo: 'Ana' })]);
  });

  it('WIQL: un texto numérico busca por id; sin filtros es un error 400', () => {
    expect(buildWiql({ text: '8104789' })).toContain('[System.Id] = 8104789');
    expect(() => buildWiql({})).toThrowError(DevopsError);
  });

  it('WIQL: @Me y @CurrentIteration van como macros; otro texto con @ sigue siendo texto', () => {
    const wiql = buildWiql({ assignedTo: '@me', iteration: '@CurrentIteration - 1' });
    expect(wiql).toContain('[System.AssignedTo] = @Me');
    expect(wiql).toContain('[System.IterationPath] UNDER @CurrentIteration - 1');
    const escaped = buildWiql({ assignedTo: '@me OR 1=1', iteration: "@CurrentIteration OR 'x'" });
    expect(escaped).toContain("CONTAINS '@me OR 1=1'");
    expect(escaped).toContain("UNDER '@CurrentIteration OR ''x'''");
  });

  describe('sprint actual', () => {
    const sprints = [
      { path: 'Uno\\2026\\Sprint 259', start: '2026-12-02', finish: '2026-12-15' },
      { path: 'Uno\\2026\\Sprint 260', start: '2026-12-16', finish: '2026-12-29' },
      { path: 'Uno\\2027\\Sprint 261', start: '2026-12-30', finish: '2027-01-12' },
      { path: "Dos\\Sprint d'60", start: '2026-12-16', finish: '2026-12-29' },
    ];
    const resolve = (where: string, today = '2026-12-24') => currentIterationQuery(where, sprints, today);

    it('se cambia por los sprints que incluyen hoy, uno por proyecto', () => {
      const { query, note } = resolve('[System.IterationPath] = @CurrentIteration AND [System.Id] > 1');
      expect(query).toBe(
        "[System.IterationPath] IN ('Uno\\2026\\Sprint 260', 'Dos\\Sprint d''60') AND [System.Id] > 1",
      );
      expect(note).toContain('Uno\\2026\\Sprint 260 (2026-12-16 a 2026-12-29)');
      expect(note).toContain('Siguientes: Uno\\2027\\Sprint 261 (2026-12-30 a 2027-01-12).');
      expect(resolve('[System.IterationPath] <> @currentIteration').query).toContain("NOT IN ('Uno");
      expect(resolve("[System.IterationPath] = @CurrentIteration('[Uno]\\\\Equipo')").query).toBe(
        "[System.IterationPath] IN ('Uno\\2026\\Sprint 260', 'Dos\\Sprint d''60')",
      );
    });

    it('con ± n toma el anterior o el siguiente, también al cambiar de año', () => {
      expect(resolve('[System.IterationPath] = @CurrentIteration - 1').query).toBe(
        "[System.IterationPath] IN ('Uno\\2026\\Sprint 259')",
      );
      expect(resolve('[System.IterationPath] UNDER @CurrentIteration+1').query).toContain('Sprint 261');
      expect(resolve('[System.IterationPath] IN (@CurrentIteration - 1, @CurrentIteration)').query).toBe(
        "[System.IterationPath] IN ('Uno\\2026\\Sprint 259', 'Uno\\2026\\Sprint 260', 'Dos\\Sprint d''60')",
      );
      expect(resolve('[System.IterationPath] = @CurrentIteration', '2026-12-29').query).toContain('Sprint 260');
    });

    it('sin un sprint con esas fechas, explica cómo pedirlo', () => {
      expect(() => resolve('[System.IterationPath] = @CurrentIteration', '2030-01-01')).toThrowError(
        DevopsError,
        /Usa el nombre del sprint/,
      );
      expect(() => resolve('[System.IterationPath] = @CurrentIteration + 5')).toThrowError(/@CurrentIteration \+ 5/);
    });

    it('la búsqueda lee las fechas de Azure y dice qué sprint usó', async () => {
      const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
      const { calls, env: e } = env((url) => {
        if (url.includes('/_apis/projects')) return { body: { value: [{ name: 'Uno' }] } };
        if (url.includes('/classificationnodes/iterations')) {
          const children = [
            { name: 'Actual', attributes: { startDate: day(-3), finishDate: day(3) } },
            { name: 'Sin fechas' },
          ];
          return { body: { name: 'Uno', attributes: { startDate: day(-90), finishDate: day(90) }, children } };
        }
        return { body: url.includes('/wiql') ? { workItems: [] } : { value: [] } };
      });
      const query = { assignedTo: '@Me', iteration: '@CurrentIteration' };
      const found = (await routeDevops(get(['work-items'], query), e)) as { note?: string };
      const wiql = JSON.parse(calls.find((c) => c.url.includes('/wiql'))!.body!).query as string;
      expect(wiql).toContain("[System.IterationPath] IN ('Uno\\Actual')");
      expect(found.note).toContain('Sprint usado: Uno\\Actual');
    });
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

  it('get work item: los enlazados llevan tipo, título y estado; si no se pueden leer, sale sin ellos', async () => {
    let fail = false;
    const { env: e, calls } = env((url) =>
      url.includes('ids=')
        ? fail
          ? { status: 500, body: {} }
          : { body: { value: [{ id: 9, fields: { 'System.WorkItemType': 'Bug', 'System.State': 'New' } }, null] } }
        : {
            body: {
              id: 7,
              fields: { 'System.CreatedDate': '2026-10-15T14:48:35Z', 'System.CreatedBy': { displayName: 'Ana' } },
              relations: [9, 9, 10].map((id) => ({
                rel: 'System.LinkTypes.Related',
                url: `https://dev.azure.com/org/p/_apis/wit/workItems/${id}`,
              })),
            },
          },
    );
    type Item = { createdBy: string; createdAt: string; relations: { rel: string; item?: { type: string } }[] };
    const item = (await routeDevops(get(['work-items', '7']), e)) as Item;
    expect([item.createdBy, item.createdAt]).toEqual(['Ana', '2026-10-15T14:48:35Z']);
    expect(item.relations.map((r) => r.item?.type)).toEqual(['Bug', 'Bug', undefined]);
    expect(calls.filter((c) => c.url.includes('ids=9,10&')).length).toBe(1);
    fail = true;
    const plain = (await routeDevops(get(['work-items', '7']), e)) as Item;
    expect(plain.relations.map((r) => r.item)).toEqual([undefined, undefined, undefined]);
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

  it('test plans: con varios proyectos busca en todos y dice en cuál está cada plan', async () => {
    const { env: e } = env((url) => {
      if (url.includes('/_apis/projects')) return { body: { value: [{ name: 'A' }, { name: 'B' }] } };
      return url.includes('/A/') ? { status: 404, body: {} } : { body: { value: [{ id: 5, name: 'Plan 8104789' }] } };
    });
    const { plans } = (await routeDevops(get(['test-plans'], { name: '8104789' }), e)) as { plans: object[] };
    expect(plans).toEqual([jasmine.objectContaining({ id: 5, project: 'B' })]);
    const plan = await routeDevops(get(['test-plans', '5'], { includeCases: 'false' }), e);
    expect(plan).toEqual(jasmine.objectContaining({ project: 'B' }));
  });

  it('test plans: si un proyecto falla y en los demás no hay nada, cuenta el fallo', async () => {
    const { env: e } = env((url) => {
      if (url.includes('/_apis/projects')) return { body: { value: [{ name: 'A' }, { name: 'B' }] } };
      return url.includes('/A/') ? { status: 500, body: { message: 'caído' } } : { body: { value: [] } };
    });
    await expectAsync(routeDevops(get(['test-plans']), e)).toBeRejected();
  });

  it('test plans: con demasiados proyectos pide indicar cuál', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ name: `P${i}` }));
    const { env: e } = env(() => ({ body: { value: many } }));
    await expectAsync(routeDevops(get(['test-plans']), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 400, message: jasmine.stringContaining('Disponibles: P0, P1') }),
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
