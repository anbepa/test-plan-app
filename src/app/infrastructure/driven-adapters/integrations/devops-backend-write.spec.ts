import {
  DevopsError,
  routeDevops,
  type DevopsEnv,
  type FetchResponse,
} from '../../../../../api/integrations/azure-devops/_devops';

type Route = (url: string, init: { method: string; body?: string }) => { status?: number; body: unknown };

/** `fetch` simulado: registra las llamadas y responde según la URL. */
function env(route: Route) {
  const calls: { url: string; method: string; body?: string; contentType?: string }[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body, contentType: init.headers['Content-Type'] });
    const { status = 200, body } = route(url, init);
    return { ok: status < 400, status, json: async () => body } as FetchResponse;
  };
  const e: DevopsEnv = { organization: 'org', defaultProject: 'Proyecto', authorization: 'Basic X', fetch };
  return { calls, env: e };
}

const req = (method: string, segments: string[], body: unknown) => ({ method, segments, query: {}, body });

describe('Backend devops/[...path] · escrituras (Fase 3)', () => {
  it('POST test-plans crea el plan en el proyecto y devuelve id y suite raíz', async () => {
    const { calls, env: e } = env(() => ({
      body: { id: 77, name: 'Plan HU 1', rootSuite: { id: 78 }, _links: { web: { href: 'https://x/77' } } },
    }));
    const result = await routeDevops(req('POST', ['test-plans'], { name: ' Plan HU 1 ', iteration: 'P\\Sprint 1' }), e);
    expect(calls[0].url).toBe('https://dev.azure.com/org/Proyecto/_apis/testplan/plans?api-version=7.1');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body!)).toEqual({ name: 'Plan HU 1', iteration: 'P\\Sprint 1' });
    expect(result).toEqual({ id: 77, name: 'Plan HU 1', rootSuiteId: 78, url: 'https://x/77' });
  });

  it('POST test-plans sin nombre → 400 sin llamar a Azure', async () => {
    const { calls, env: e } = env(() => ({ body: {} }));
    await expectAsync(routeDevops(req('POST', ['test-plans'], { name: '  ' }), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 400 }),
    );
    expect(calls.length).toBe(0);
  });

  it('POST suites sin padre usa la suite raíz del plan', async () => {
    const { calls, env: e } = env((url, init) =>
      init.method === 'GET' ? { body: { id: 5, rootSuite: { id: 9 } } } : { body: { id: 10, name: 'Regresión' } },
    );
    const result = await routeDevops(req('POST', ['test-plans', '5', 'suites'], { name: 'Regresión' }), e);
    expect(calls[0].url).toContain('/_apis/testplan/Plans/5?');
    expect(JSON.parse(calls[1].body!)).toEqual({
      suiteType: 'staticTestSuite',
      name: 'Regresión',
      parentSuite: { id: 9 },
    });
    expect(result).toEqual({ id: 10, name: 'Regresión' });
  });

  it('POST links agrega un Hyperlink con json-patch', async () => {
    const { calls, env: e } = env(() => ({ body: { id: 8104789 } }));
    await routeDevops(
      req('POST', ['work-items', '8104789', 'links'], { url: 'https://app/plan/1', comment: 'Plan de pruebas' }),
      e,
    );
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].contentType).toBe('application/json-patch+json');
    expect(calls[0].url).toBe('https://dev.azure.com/org/_apis/wit/workitems/8104789?api-version=7.1');
    expect(JSON.parse(calls[0].body!)).toEqual([
      {
        op: 'add',
        path: '/relations/-',
        value: { rel: 'Hyperlink', url: 'https://app/plan/1', attributes: { comment: 'Plan de pruebas' } },
      },
    ]);
  });

  it('POST links rechaza enlaces que no son https', async () => {
    const { calls, env: e } = env(() => ({ body: {} }));
    for (const url of ['http://app/plan', 'javascript:alert(1)', 'https://con espacio']) {
      await expectAsync(routeDevops(req('POST', ['work-items', '1', 'links'], { url }), e)).toBeRejectedWith(
        jasmine.objectContaining({ status: 400 }),
      );
    }
    expect(calls.length).toBe(0);
  });

  it('PATCH fields solo acepta la lista blanca de campos', async () => {
    const { calls, env: e } = env(() => ({ body: { id: 1 } }));
    const ok = await routeDevops(
      req('PATCH', ['work-items', '1', 'fields'], { fields: { 'System.State': 'Active', 'System.History': 'Hola' } }),
      e,
    );
    expect(ok).toEqual({ workItemId: 1, updated: ['System.State', 'System.History'] });
    expect(JSON.parse(calls[0].body!)).toEqual([
      { op: 'add', path: '/fields/System.State', value: 'Active' },
      { op: 'add', path: '/fields/System.History', value: 'Hola' },
    ]);

    await expectAsync(
      routeDevops(req('PATCH', ['work-items', '1', 'fields'], { fields: { 'System.AreaPath': 'X' } }), e),
    ).toBeRejectedWith(jasmine.objectContaining({ status: 400, message: 'No se permite cambiar System.AreaPath.' }));
    expect(calls.length).toBe(1);
  });

  it('ids no numéricos y rutas desconocidas no llegan a Azure', async () => {
    const { calls, env: e } = env(() => ({ body: {} }));
    await expectAsync(
      routeDevops(req('POST', ['work-items', '1;DROP', 'links'], { url: 'https://a' }), e),
    ).toBeRejectedWith(jasmine.objectContaining({ status: 400 }));
    await expectAsync(routeDevops(req('POST', ['work-items', '1', 'delete'], {}), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 405 }),
    );
    await expectAsync(routeDevops(req('POST', ['pipelines', '1'], {}), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 404 }),
    );
    await expectAsync(routeDevops(req('DELETE', ['work-items', '1'], {}), e)).toBeRejectedWith(
      jasmine.objectContaining({ status: 405 }),
    );
    expect(calls.length).toBe(0);
  });

  it('un 400 de Azure devuelve su mensaje recortado; 401/403 se marcan como PAT rechazado', async () => {
    const bad = env(() => ({ status: 400, body: { message: 'El nombre ya existe' } }));
    await expectAsync(routeDevops(req('POST', ['test-plans'], { name: 'X' }), bad.env)).toBeRejectedWith(
      jasmine.objectContaining({ status: 400, message: 'Azure DevOps rechazó el pedido: El nombre ya existe' }),
    );
    const denied = env(() => ({ status: 403, body: {} }));
    try {
      await routeDevops(req('POST', ['work-items', '1', 'links'], { url: 'https://a/b' }), denied.env);
      fail('debía fallar');
    } catch (error) {
      expect(error instanceof DevopsError && error.azureStatus).toBe(403);
    }
  });
});
