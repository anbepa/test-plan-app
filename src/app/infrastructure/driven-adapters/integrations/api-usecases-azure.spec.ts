import { ApiError } from '../../../../../api/_core/errors';
import type { AzureConnectionGateway, AzureConnectionSecret } from '../../../../../api/_core/ports';
import {
  type AzureConnectionDeps,
  getConnection,
  removeConnection,
  saveConnection,
  validateConnection,
} from '../../../../../api/_usecases/azure-connection';
import {
  type AzureWorkItemDeps,
  getWorkItem,
  importUserStory,
  updateFields,
  uploadEvidence,
} from '../../../../../api/_usecases/azure-work-item';
import { maskTokenHint } from '../../../../../api/integrations/azure-devops/_shared';
import { useNodeGlobals } from './api-fakes.spec';

const TOKEN = 'token-secreto-1234';
const SECRET: AzureConnectionSecret = {
  id: 'c1',
  organization: 'mi-org',
  status: 'connected',
  token_hint: '••••1234',
  last_validated_at: null,
  updated_at: null,
  personal_access_token: TOKEN,
};

/** Conexión en memoria: `find` nunca entrega el token, como la función de la base de datos. */
function memory(secret: AzureConnectionSecret | null = SECRET) {
  const { personal_access_token: _token, ...visible } = secret ?? SECRET;
  return jasmine.createSpyObj<AzureConnectionGateway>('connections', {
    find: Promise.resolve(secret && visible),
    findWithSecret: Promise.resolve(secret),
    save: Promise.resolve({ ...visible, token_hint: '' }),
    updateStatus: Promise.resolve(),
    remove: Promise.resolve(),
  });
}

async function failure(work: Promise<unknown>): Promise<ApiError> {
  const error = await work.then(
    () => fail('Debía fallar'),
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('Reglas del back · conexión de Azure DevOps', () => {
  const deps = (connections = memory(), checkToken = () => Promise.resolve()): AzureConnectionDeps => ({
    connections,
    checkToken,
    normalizeOrganization: (raw) => raw.trim().toLowerCase(),
    tokenHint: maskTokenHint,
  });

  it('nunca devuelve el token guardado, solo su pista', async () => {
    const views = [
      await getConnection(deps(), 'u1', null),
      await saveConnection(deps(), 'u1', { organization: 'Mi-Org', token: TOKEN }),
      await validateConnection(deps(), 'u1', ''),
    ];
    for (const view of views) {
      expect(JSON.stringify(view)).not.toContain(TOKEN);
      expect(view?.tokenHint).toBe('••••1234');
    }
  });

  it('no guarda un token vacío ni uno que Azure rechaza', async () => {
    const connections = memory();
    const rejected = () => Promise.reject(new ApiError(401, 'PAT inválido'));
    expect((await failure(saveConnection(deps(connections), 'u1', { organization: 'o', token: '  ' }))).status).toBe(
      400,
    );
    expect(
      (await failure(saveConnection(deps(connections, rejected), 'u1', { organization: 'o', token: TOKEN }))).status,
    ).toBe(401);
    expect(connections.save).not.toHaveBeenCalled();
  });

  it('al validar marca la conexión según lo que responda Azure', async () => {
    const cases: [number, string][] = [
      [401, 'invalid'],
      [502, 'expired'],
    ];
    for (const [status, saved] of cases) {
      const connections = memory();
      const error = new ApiError(status, 'Azure no aceptó');
      await failure(
        validateConnection(
          deps(connections, () => Promise.reject(error)),
          'u1',
          '',
        ),
      );
      expect(connections.updateStatus).toHaveBeenCalledOnceWith('u1', 'mi-org', saved as 'invalid');
    }
    expect((await failure(validateConnection(deps(memory(null)), 'u1', ''))).status).toBe(404);
  });

  it('para desconectar exige la organización', async () => {
    const connections = memory();
    expect((await failure(removeConnection(deps(connections), 'u1', null))).status).toBe(400);
    expect(await removeConnection(deps(connections), 'u1', 'Mi-Org')).toEqual({ success: true });
    expect(connections.remove).toHaveBeenCalledOnceWith('u1', 'mi-org');
  });
});

describe('Reglas del back · evidencias y campos en Azure DevOps', () => {
  useNodeGlobals();
  const STORAGE = 'https://base.ejemplo.co';
  const REPORT = `${STORAGE}/storage/v1/object/sign/evidencias/u1/reporte.zip?token=x`;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  function setup(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, connections = memory()) {
    const http = jasmine.createSpy('fetch').and.callFake(fetchImpl);
    const deps: AzureWorkItemDeps = { connections, fetch: http as unknown as typeof fetch, storageUrl: STORAGE };
    return { deps, http, connections };
  }

  beforeEach(() => {
    spyOn(console, 'error');
    spyOn(console, 'warn');
  });

  it('solo descarga reportes del Supabase de la app', async () => {
    const { deps, http } = setup(() => Promise.resolve(json({})));
    const others = [
      'https://otro-sitio.com/reporte.zip',
      'http://base.ejemplo.co/reporte.zip',
      'https://base.ejemplo.co.otro.com/reporte.zip',
      'https://usuario:clave@base.ejemplo.co/reporte.zip',
      'http://169.254.169.254/latest/meta-data',
      'file:///etc/passwd',
      'no es una dirección',
    ];
    for (const artifactDownloadUrl of others) {
      const error = await failure(uploadEvidence(deps, 'u1', '7', { projectId: 'p', artifactDownloadUrl }));
      expect(error.status).withContext(artifactDownloadUrl).toBe(400);
      expect(error.body).toEqual({ error: 'La dirección del reporte no es válida.' });
    }
    expect(http).not.toHaveBeenCalled();
  });

  it('no sigue redirecciones al descargar el reporte', async () => {
    const { deps, http } = setup((_url, init) =>
      init?.redirect === 'error' ? Promise.reject(new TypeError('redirección')) : Promise.resolve(json({})),
    );
    const error = await failure(uploadEvidence(deps, 'u1', '7', { projectId: 'p', artifactDownloadUrl: REPORT }));
    expect(error.status).toBe(500);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('si Azure rechaza el token responde 424 y marca la conexión como vencida', async () => {
    const { deps, connections } = setup(() => Promise.resolve(json({}, 401)));
    const error = await failure(getWorkItem(deps, 'u1', '7'));
    expect(error.status).toBe(424);
    expect(error.body?.['code']).toBe('AZURE_PAT_INVALID');
    expect(connections.updateStatus).toHaveBeenCalledOnceWith('u1', 'mi-org', 'expired');
  });

  it('si solo falta permiso responde 424 sin marcarla como vencida', async () => {
    const { deps, connections } = setup(() => Promise.resolve(json({}, 403)));
    const error = await failure(getWorkItem(deps, 'u1', '7'));
    expect(error.status).toBe(424);
    expect(error.body?.['code']).toBe('AZURE_PAT_FORBIDDEN');
    expect(connections.updateStatus).not.toHaveBeenCalled();
  });

  it('distingue plan inexistente, sin conexión y sin campos', async () => {
    const missing = setup(() => Promise.resolve(json({}, 404)));
    expect((await failure(getWorkItem(missing.deps, 'u1', '7'))).status).toBe(404);
    const offline = setup(() => Promise.resolve(json({})), memory(null));
    expect((await failure(getWorkItem(offline.deps, 'u1', '7'))).body?.['code']).toBe('NO_CONNECTION');
    const empty = setup(() => Promise.resolve(json({})));
    expect((await failure(updateFields(empty.deps, 'u1', '7', { title: ' ' }))).status).toBe(400);
    expect(empty.http).not.toHaveBeenCalled();
  });

  it('importa la HU solo con un número válido', async () => {
    const importStory = jasmine.createSpy('importStory').and.resolveTo({ id: 7 });
    const deps = { connections: memory(), importStory };
    for (const id of ['abc', 0, -1, 1.5]) expect((await failure(importUserStory(deps, 'u1', id))).status).toBe(400);
    expect(importStory).not.toHaveBeenCalled();
    expect(await importUserStory(deps, 'u1', '7')).toEqual({ id: 7 });
    expect(importStory).toHaveBeenCalledOnceWith('mi-org', TOKEN, 7);
  });
});
