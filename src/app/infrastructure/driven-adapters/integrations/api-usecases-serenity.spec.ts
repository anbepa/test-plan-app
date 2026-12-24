import { ApiError } from '../../../../../api/_core/errors';
import type {
  AzureConnectionGateway,
  FileStorageGateway,
  SerenityConfigGateway,
  SerenityReportGateway,
} from '../../../../../api/_core/ports';
import { resolveSerenityConfig, type SerenityRuntimeConfig } from '../../../../../api/_usecases/serenity-config';
import {
  pollReport,
  type SerenityReportDeps,
  signReportLink,
  startReport,
} from '../../../../../api/_usecases/serenity-report';
import { useNodeGlobals } from './api-fakes.spec';

const CONFIG: SerenityRuntimeConfig = {
  azureOrganization: 'mi-org',
  azureProject: 'mi-proyecto',
  releaseDefinitionId: 5,
  pipelineName: 'Serenity',
  branch: 'trunk',
  personalAccessToken: 'token-global',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function failure(work: Promise<unknown>): Promise<ApiError> {
  const error = await work.then(
    () => fail('Debía fallar'),
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

const azure = (token: string | null) =>
  jasmine.createSpyObj<AzureConnectionGateway>('connections', {
    find: Promise.resolve({ organization: 'mi-org', status: 'connected' } as never),
    findWithSecret: Promise.resolve(token === null ? null : ({ personal_access_token: token } as never)),
    updateStatus: Promise.resolve(),
  });

describe('Reglas del back · reporte Serenity', () => {
  useNodeGlobals();
  function setup(response: Response, artifactUrl: string | null = null) {
    const storage = jasmine.createSpyObj<FileStorageGateway>('storage', {
      upload: Promise.resolve(),
      sign: Promise.resolve('https://base.ejemplo.co/firmado'),
      remove: Promise.resolve(),
    });
    const reports = jasmine.createSpyObj<SerenityReportGateway>('reports', {
      findForUser: Promise.resolve(artifactUrl ? { id: 'r1', artifact_download_url: artifactUrl } : null),
      listPrevious: Promise.resolve([]),
      removePrevious: Promise.resolve(),
      savePending: Promise.resolve(),
    });
    const connections = azure('token');
    const http = jasmine.createSpy('fetch').and.resolveTo(response);
    const deps: SerenityReportDeps = { reports, storage, connections, fetch: http as unknown as typeof fetch };
    return { deps, storage, reports, connections, http };
  }

  beforeEach(() => {
    spyOn(console, 'log');
    spyOn(console, 'warn');
    spyOn(console, 'error');
  });

  it('no firma un archivo que no sea del propio usuario', async () => {
    const { deps, storage, http } = setup(json({ id: 9 }));
    const others = [
      'u2/serenity-bundles/a.json',
      'u1/evidencias/foto.png',
      'u1/serenity-bundles/../../u2/serenity-bundles/a.json',
      'u1/serenity-bundles/..%2F..%2Fu2/a.json',
      'u1/serenity-bundles/carpeta/a.json',
      'u1/serenity-bundles/a.zip',
      'u10/serenity-bundles/a.json',
    ];
    for (const bundlePath of others) {
      const error = await failure(startReport(deps, 'u1', CONFIG, { bundlePath }));
      expect(error.status).withContext(bundlePath).toBe(400);
      expect(error.body).toEqual({ error: 'El bundle no pertenece a tu usuario.' });
    }
    // `bundleUrl` ya no se acepta: sin archivo propio no hay nada que enviar.
    expect((await failure(startReport(deps, 'u1', CONFIG, { bundleUrl: 'https://otro.com/x.json' }))).status).toBe(400);
    expect(storage.sign).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it('acepta el nombre que genera la app, crea el release y deja el reporte pendiente', async () => {
    const { deps, storage, reports, http } = setup(json({ id: 9 }));
    const bundlePath = 'u1/serenity-bundles/1766601000000-ab12cd.json';
    const result = await startReport(deps, 'u1', CONFIG, { bundlePath, executionId: 'e1' });
    expect(result).toEqual(jasmine.objectContaining({ success: true, phase: 'running', releaseId: 9 }));
    expect(storage.sign).toHaveBeenCalledOnceWith('execution-evidence', bundlePath, 21600);
    expect(JSON.parse(http.calls.mostRecent().args[1].body).definitionId).toBe(5);
    expect(reports.savePending).toHaveBeenCalledOnceWith({ id: result.jobId, userId: 'u1', executionId: 'e1' });
  });

  it('si Azure rechaza el token responde 424, borra el archivo y marca la conexión', async () => {
    const { deps, storage, reports, connections } = setup(json({}, 401));
    const bundlePath = 'u1/serenity-bundles/a.json';
    const error = await failure(startReport(deps, 'u1', CONFIG, { bundlePath }));
    expect(error.status).toBe(424);
    expect(error.body?.['code']).toBe('AZURE_PAT_INVALID');
    expect(storage.remove).toHaveBeenCalledOnceWith('execution-evidence', [bundlePath]);
    expect(connections.updateStatus).toHaveBeenCalledOnceWith('u1', 'mi-org', 'expired');
    expect(reports.savePending).not.toHaveBeenCalled();
  });

  it('informa el estado del release y limpia el archivo solo al terminar', async () => {
    const running = setup(json({ environments: [{ status: 'inProgress' }] }));
    const query = { releaseId: '9', jobId: 'j1' };
    expect(await pollReport(running.deps, 'u1', CONFIG, query)).toEqual(
      jasmine.objectContaining({ status: 'running' }),
    );
    expect(running.storage.remove).not.toHaveBeenCalled();

    const done = setup(json({ environments: [{ status: 'succeeded' }] }));
    expect(await pollReport(done.deps, 'u1', CONFIG, query)).toEqual(jasmine.objectContaining({ phase: 'completed' }));
    expect(done.storage.remove).toHaveBeenCalledOnceWith('execution-evidence', ['u1/serenity-bundles/j1.json']);

    expect((await failure(pollReport(done.deps, 'u1', null, query))).status).toBe(400);
    expect((await failure(pollReport(done.deps, 'u1', CONFIG, {}))).status).toBe(400);
  });

  it('vuelve a firmar el enlace solo si el reporte es del usuario', async () => {
    const url = 'https://base.ejemplo.co/storage/v1/object/sign/reportes/u1/r1.zip?token=viejo';
    const { deps, storage, reports } = setup(json({}), url);
    expect(await signReportLink(deps, 'u1', 'r1')).toEqual({ url: 'https://base.ejemplo.co/firmado' });
    expect(reports.findForUser).toHaveBeenCalledOnceWith('r1', 'u1');
    expect(storage.sign).toHaveBeenCalledOnceWith('reportes', 'u1/r1.zip', 3600);
    storage.sign.and.resolveTo(null);
    expect((await failure(signReportLink(deps, 'u1', 'r1'))).status).toBe(410);
    expect((await failure(signReportLink(setup(json({})).deps, 'u1', 'r1'))).status).toBe(404);
  });
});

describe('Reglas del back · configuración de Serenity', () => {
  const OWN = {
    azure_organization: 'org-propia',
    azure_project: 'p',
    release_definition_id: 8,
    pipeline_name: 'x',
    branch: 'trunk',
    personal_access_token: 'token-serenity',
  };
  const serenity = (find: () => Promise<typeof OWN | null>): SerenityConfigGateway => ({ findWithSecret: find });

  it('usa la del usuario, con el token de su conexión principal', async () => {
    const deps = {
      serenity: serenity(() => Promise.resolve(OWN)),
      connections: azure('token-usuario'),
      fromEnv: () => CONFIG,
    };
    const config = await resolveSerenityConfig(deps, 'u1');
    expect(config?.azureOrganization).toBe('org-propia');
    expect(config?.personalAccessToken).toBe('token-usuario');
  });

  it('sin la suya, o si la base falla, usa la global', async () => {
    spyOn(console, 'warn');
    const without = {
      serenity: serenity(() => Promise.resolve(null)),
      connections: azure(null),
      fromEnv: () => CONFIG,
    };
    expect(await resolveSerenityConfig(without, 'u1')).toEqual(CONFIG);
    const broken = { ...without, serenity: serenity(() => Promise.reject(new Error('base caída'))) };
    expect(await resolveSerenityConfig(broken, 'u1')).toEqual(CONFIG);
    expect(await resolveSerenityConfig({ ...without, fromEnv: () => null }, 'u1')).toBeNull();
  });
});
