import { ApiError } from '../../../../../api/_core/errors';
import type {
  AuthenticatedUser,
  CopilotConnectionGateway,
  CopilotConnectionSecret,
} from '../../../../../api/_core/ports';
import {
  chatAccess,
  completeDeviceLogin,
  type CopilotConnectionDeps,
  getConnection,
  listModels,
  savePreferences,
  validateConnection,
} from '../../../../../api/_usecases/copilot-connection';
import { type RiskMatrixDeps, uploadRisks } from '../../../../../api/_usecases/risk-matrix';

const TOKEN = 'token-copilot-9876';
const SECRET: CopilotConnectionSecret = {
  id: 'g1',
  user_id: 'u1',
  enabled: true,
  selected_model: 'modelo-a',
  status: 'connected',
  token_hint: '••••9876',
  last_validated_at: null,
  updated_at: null,
  token: TOKEN,
};
const USER: AuthenticatedUser = {
  id: 'u1',
  metadata: { copilot_efforts: { 'modelo-b': 'low', 'modelo-c': 'inventado' } },
};

async function failure(work: Promise<unknown>): Promise<ApiError> {
  const error = await work.then(
    () => fail('Debía fallar'),
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('Reglas del back · conexión de Copilot', () => {
  function setup(secret: CopilotConnectionSecret | null = SECRET) {
    const connections = jasmine.createSpyObj<CopilotConnectionGateway>('connections', {
      find: Promise.resolve(secret),
      findWithSecret: Promise.resolve(secret),
      save: Promise.resolve(SECRET),
      updateStatus: Promise.resolve(),
      remove: Promise.resolve(),
    });
    const deps = {
      connections,
      efforts: { save: jasmine.createSpy('efforts').and.resolveTo() },
      validateToken: jasmine.createSpy('validateToken').and.resolveTo(),
      assertAccess: jasmine.createSpy('assertAccess').and.resolveTo(),
      listModels: jasmine.createSpy('listModels').and.resolveTo({ models: [{ id: 'modelo-a' }], source: 'sdk' }),
    } satisfies CopilotConnectionDeps;
    return { deps, connections };
  }

  it('nunca devuelve el token al navegador', async () => {
    const { deps } = setup();
    const answers = [
      await getConnection(deps, 'u1'),
      await savePreferences(deps, USER, { enabled: true, selectedModel: null, effort: null }),
      await validateConnection(deps, 'u1'),
      await listModels(deps, USER),
      await completeDeviceLogin(deps, 'u1', TOKEN, { enabled: true, selectedModel: null }),
    ];
    expect(JSON.stringify(answers)).not.toContain(TOKEN);
  });

  it('guarda el esfuerzo junto a los que ya había y rechaza niveles inventados', async () => {
    const { deps, connections } = setup();
    await savePreferences(deps, USER, { enabled: null, selectedModel: 'modelo-a', effort: 'high' });
    expect(deps.efforts.save).toHaveBeenCalledOnceWith('u1', { 'modelo-b': 'low', 'modelo-a': 'high' });
    connections.save.calls.reset();
    const bad = savePreferences(deps, USER, { enabled: null, selectedModel: 'modelo-a', effort: 'altísimo' });
    expect((await failure(bad)).status).toBe(400);
    expect(connections.save).not.toHaveBeenCalled();
  });

  it('no guarda la cuenta si GitHub la rechaza o no tiene Copilot', async () => {
    for (const step of ['validateToken', 'assertAccess'] as const) {
      const { deps, connections } = setup();
      deps[step].and.rejectWith(new ApiError(403, 'sin acceso'));
      await failure(completeDeviceLogin(deps, 'u1', TOKEN, { enabled: true, selectedModel: null }));
      expect(connections.save).withContext(step).not.toHaveBeenCalled();
    }
  });

  it('el chat exige conexión y que Copilot esté encendido', async () => {
    expect((await failure(chatAccess(setup(null).deps, USER))).status).toBe(404);
    expect((await failure(chatAccess(setup({ ...SECRET, enabled: false }).deps, USER))).status).toBe(409);
    expect(await chatAccess(setup().deps, USER)).toEqual({
      token: TOKEN,
      selectedModel: 'modelo-a',
      efforts: { 'modelo-b': 'low' },
    });
  });
});

describe('Reglas del back · Matriz de Riesgos', () => {
  const risk = (id: string, descripcion: string) => ({
    id_riesgo: id,
    fecha_identificacion_riesgo: '24/12/2026',
    nombre_responsable: 'QA',
    descripcion,
    codigo_aplicacion: 'APP',
    id_testplan: '7',
    clasificacion_riesgo: 'Alto',
  });

  function setup(existing: unknown, over: Partial<RiskMatrixDeps> = {}) {
    const http = jasmine
      .createSpy('fetch')
      .and.callFake((_url: string, init: RequestInit) =>
        Promise.resolve(new Response(JSON.stringify(init.method === 'GET' ? existing : {}))),
      );
    const deps: RiskMatrixDeps = {
      fetch: http as unknown as typeof fetch,
      apiKey: 'clave',
      baseUrl: 'https://riesgos.ejemplo.co',
      ...over,
    };
    return { deps, http };
  }

  it('sin clave responde 501 y no llama al servicio', async () => {
    const { deps, http } = setup([], { apiKey: '' });
    const error = await failure(uploadRisks(deps, '7', { risks: [risk('1', 'a')] }));
    expect(error.status).toBe(501);
    expect(error.body?.['code']).toBe('RISK_MATRIX_NOT_CONFIGURED');
    expect(http).not.toHaveBeenCalled();
  });

  it('crea solo los riesgos que el plan no tiene', async () => {
    const { deps, http } = setup([{ descripcion: 'Ya Existe' }]);
    const result = await uploadRisks(deps, '7', { risks: [risk('1', 'ya existe'), risk('2', 'nuevo')] });
    expect(result).toEqual({ created: ['2'], skipped: ['1'] });
    // Una consulta y, por el riesgo nuevo, el registro en la aplicación y su asociación al plan.
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('rechaza datos incompletos o de otro plan antes de escribir', async () => {
    const { deps, http } = setup([]);
    const other = { ...risk('1', 'a'), id_testplan: '8' };
    for (const risks of [[], [other], [{ ...risk('1', '') }]]) {
      expect((await failure(uploadRisks(deps, '7', { risks }))).status).toBe(400);
    }
    expect(http).not.toHaveBeenCalled();
  });
});
