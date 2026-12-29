import { routeDevops, type DevopsEnv, type FetchResponse } from '../../../../../api/integrations/azure-devops/_devops';
import {
  automationBranchName,
  javaMembers,
  stepDefinitionsIn,
  validateAutomation,
  type ValidationBase,
} from '../../../../../api/integrations/azure-devops/_automation-validate';
import { githubTokenFromEnv } from '../../../../../api/integrations/azure-devops/_automation-github';
import {
  applyQuickRun,
  cleanTag,
  compareFailures,
  failedTestsIn,
  restoreQuickRun,
} from '../../../../../api/integrations/azure-devops/_automation-release';
import {
  automationConfig,
  featureSummary,
  javaClass,
  validRepoPath,
} from '../../../../../api/integrations/azure-devops/_devops-automation';

type Route = (url: string, method: string, body?: string) => { status?: number; body: unknown };

function env(route: Route, githubToken?: string) {
  const calls: { url: string; method: string; body?: string; auth?: string }[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body, auth: init.headers['Authorization'] });
    const { status = 200, body } = route(url, init.method, init.body);
    return {
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    } as FetchResponse;
  };
  const e: DevopsEnv = { organization: 'org', authorization: 'Basic X', fetch, githubToken };
  return { calls, env: e };
}

const R = 'ms_maintenance_test/SAF_ms_maintenance';
const PKG = 'co.com.bancolombia.certification.saf';
const STEPS_JAVA = `package ${PKG}.stepdefinitions;
public class Existing {
    @Given("the user deletes obligation data for the configured obligation")
    public void deleteObligationData() {}
    @And("the user has an obligation state {string}")
    public void setObligationState(String state) {}
}`;

const base: ValidationBase = {
  root: R,
  files: [
    `${R}/src/test/resources/features/initial_conditions_maintenance_creation.feature`,
    `${R}/src/test/java/co/com/bancolombia/certification/saf/stepdefinitions/Existing.java`,
  ],
  steps: stepDefinitionsIn(
    STEPS_JAVA,
    `${R}/src/test/java/co/com/bancolombia/certification/saf/stepdefinitions/Existing.java`,
  ),
  classes: [
    { fqn: `${PKG}.models.MaintenanceCase`, file: 'x' },
    {
      fqn: `${PKG}.utils.ActorMemory`,
      file: 'x',
      members: javaMembers(`public final class ActorMemory {
    public static final String MAINTENANCE_CASE = "maintenanceCase";
    private ActorMemory() {
    }
}`),
    },
    {
      fqn: `${PKG}.enums.RestService`,
      file: 'x',
      members: javaMembers(`public enum RestService {
    BASE_URL("https://host/saf/api"),
    MAINTENANCE_EXECUTION_MASSIVE_UPLOAD("/maintenance_execution/massive/upload");
    private final String url;
    RestService(String url) { this.url = url; }
    public String getUrl() { return url; }
}`),
    },
  ],
  imports: [
    'org.junit.platform.suite.api.SelectClasspathResource',
    'org.junit.platform.suite.api.Suite',
    'io.cucumber.java.After',
    'io.cucumber.java.en.Then',
    'io.cucumber.java.en.When',
  ],
  features: [{ file: 'f', tags: [], scenarios: [{ name: 'x', tags: ['@MaintenanceAfterTotal'] }] }],
  runners: [{ file: 'r', resource: 'features/initial_conditions_maintenance_creation.feature' }],
};

function goodAutomation() {
  return [
    {
      path: `${R}/src/test/resources/features/massive_upload_validation.feature`,
      content: `@HU7952558
Feature: Massive maintenance upload validation

  @MassiveUploadRejected
  Scenario: Massive upload with an invalid invoice is rejected
    Given the user deletes obligation data for the configured obligation
    And the user has an obligation state "CURRENT"
    When the user uploads the massive maintenance file with an invalid invoice
    Then the massive maintenance should be "REJECTED"
`,
    },
    {
      path: `${R}/src/test/java/co/com/bancolombia/certification/saf/runners/MassiveUploadValidation.java`,
      content: `package ${PKG}.runners;

import org.junit.platform.suite.api.SelectClasspathResource;
import org.junit.platform.suite.api.Suite;

@Suite
@SelectClasspathResource("features/massive_upload_validation.feature")
public class MassiveUploadValidation {
}
`,
    },
    {
      path: `${R}/src/test/java/co/com/bancolombia/certification/saf/stepdefinitions/MassiveUploadValidationStepDefinition.java`,
      content: `package ${PKG}.stepdefinitions;

import ${PKG}.models.MaintenanceCase;
import io.cucumber.java.After;
import io.cucumber.java.en.Then;
import io.cucumber.java.en.When;

import static ${PKG}.utils.ActorMemory.MAINTENANCE_CASE;

public class MassiveUploadValidationStepDefinition {
    @When("the user uploads the massive maintenance file with an invalid invoice")
    public void uploadInvalid() {
    }

    @Then("the massive maintenance should be {string}")
    public void stateShouldBe(String state) {
    }

    @After("@MassiveUploadRejected")
    public void clean() {
    }
}
`,
    },
    { path: `${R}/src/test/resources/queries/seed_e2e_massive_upload_validation.sql`, content: 'SELECT 1;' },
  ];
}

describe('Backend automatización · validación previa (Etapa 8)', () => {
  it('acepta una automatización nueva bien enlazada (reutiliza pasos, runner propio, hook con etiqueta)', () => {
    const r = validateAutomation(goodAutomation(), base, { huId: 7952558 });
    expect(r.errors).toEqual([]);
    expect(r.ok).toBeTrue();
    expect(r.summary).toEqual({ files: 4, features: 1, scenarios: 1, steps: 4, newStepDefinitions: 2 });
  });

  it('rechaza lo que rompería el pipeline o lo que ya funciona', () => {
    const files = goodAutomation();
    files[0].content = files[0].content
      .replace('@MassiveUploadRejected', '@MaintenanceAfterTotal')
      .replace(
        'When the user uploads the massive maintenance file with an invalid invoice',
        'When the user uploads a typo step',
      );
    files[2].content = files[2].content
      .replace('@After("@MassiveUploadRejected")', '@After')
      .replace('public void clean() {', 'public void clean() { Thread.sleep(10);')
      .replace('import io.cucumber.java.After;', `import io.cucumber.java.After;\nimport ${PKG}.tasks.NoExiste;`);
    files.push({
      path: `${R}/src/test/resources/features/initial_conditions_maintenance_creation.feature`,
      content: 'Feature: x',
    });
    files.push({
      path: `${R}/src/main/java/co/com/bancolombia/certification/saf/tasks/Broken.java`,
      content: `package ${PKG}.tasks;\npublic class Broken { void a( }`,
    });
    files.push({
      path: `${R}/src/main/java/co/com/bancolombia/certification/saf/tasks/Other.java`,
      content: `package ${PKG}.wrong;\npublic class Different {}`,
    });
    files.push({ path: `../otro/Archivo.java`, content: 'x' });
    const r = validateAutomation(files, base, { huId: 7952558 });
    const all = r.errors.join('\n');
    expect(r.ok).toBeFalse();
    expect(all).toContain('initial_conditions_maintenance_creation.feature: ya existe en la rama base');
    expect(all).toContain('importa co.com.bancolombia.certification.saf.tasks.NoExiste');
    expect(all).toContain('no uses Thread.sleep');
    expect(all).toContain('el hook @After debe llevar la etiqueta');
    expect(all).toContain('Broken.java: error de sintaxis Java');
    expect(all).toContain('la etiqueta @MaintenanceAfterTotal ya la usa otra feature');
    expect(all).toContain('«When the user uploads a typo step» no tiene step definition');
    expect(all).toContain('el package co.com.bancolombia.certification.saf.wrong no coincide con la carpeta');
    expect(all).toContain('la clase Different debe llamarse como el archivo (Other)');
    expect(all).toContain('../otro/Archivo.java: debe quedar dentro de');
  });

  it('detecta miembros que no existen y librerías inventadas (lo que el compilador rechazaría)', () => {
    const files = goodAutomation();
    files.push({
      path: `${R}/src/main/java/co/com/bancolombia/certification/saf/tasks/DownloadErrorFile.java`,
      content: `package ${PKG}.tasks;

import ${PKG}.enums.RestService;
import net.serenitybdd.screenplay.annotations.Inventada;

import static ${PKG}.utils.ActorMemory.VALIDATION_ERROR_FILE;

public class DownloadErrorFile {
    // RestService.EN_COMENTARIO no cuenta
    private final String ok = RestService.MAINTENANCE_EXECUTION_MASSIVE_UPLOAD.getUrl() + "RestService.EN_TEXTO";
    private final String bad = RestService.ERROR_FILE.getUrl();
}
`,
    });
    const r = validateAutomation(files, base, { huId: 7952558 });
    const text = r.errors.join('\n');
    expect(text).toContain('ActorMemory.VALIDATION_ERROR_FILE');
    expect(text).toContain('RestService.ERROR_FILE');
    expect(text).toContain('net.serenitybdd.screenplay.annotations.Inventada');
    expect(text).not.toContain('MAINTENANCE_EXECUTION_MASSIVE_UPLOAD');
    expect(text).not.toContain('EN_COMENTARIO');
    expect(text).not.toContain('EN_TEXTO');
    expect(r.errors.length).toBe(3);
  });

  it('no sube TODO, tasks vacías ni clases fuera de la carpeta de su tipo', () => {
    const files = goodAutomation();
    files.push({
      path: `${R}/src/test/java/co/com/bancolombia/certification/saf/tasks/Download.java`,
      content: `package ${PKG}.tasks;

public class Download implements Task {
    public <T extends Actor> void performAs(T actor) {
        // TODO: invocar el endpoint
    }
}
`,
    });
    const b = {
      ...base,
      classes: [...base.classes, { fqn: `${PKG}.tasks.Upload`, file: `${R}/src/main/java/x/tasks/Upload.java` }],
    };
    const text = validateAutomation(files, b, { huId: 7952558 }).errors.join('\n');
    expect(text).toContain('TODO pendientes');
    expect(text).toContain('performAs está vacío');
    expect(text).toContain('van en src/main/java');
  });

  it('exige runner, etiqueta de la HU y no duplicar pasos existentes', () => {
    const files = goodAutomation().filter((f) => !f.path.includes('/runners/'));
    files[0].content = files[0].content.replace('@HU7952558\n', '');
    files[1].content = files[1].content.replace(
      '@Then("the massive maintenance should be {string}")',
      '@Then("the user has an obligation state {string}")',
    );
    const r = validateAutomation(files, base, { huId: 7952558 });
    const all = r.errors.join('\n');
    expect(all).toContain(
      'falta un runner nuevo con @SelectClasspathResource("features/massive_upload_validation.feature")',
    );
    expect(all).toContain('debe llevar la etiqueta de la HU (@HU7952558)');
    expect(all).toContain('el paso «the user has an obligation state {string}» ya existe');
    expect(all).toContain('es ambiguo');
  });

  it('nombre de rama feature/<HU>_<FuncionCamelCase> sin tildes', () => {
    expect(automationBranchName(7952558, 'validación de la carga masiva')).toBe(
      'feature/7952558_ValidacionDeLaCargaMasiva',
    );
    expect(() => automationBranchName(1, 'x')).toThrowError(/no válido/);
  });

  it('índice: clase Java por carpeta y resumen de features con etiquetas', () => {
    expect(
      javaClass(
        `package ${PKG}.tasks;\npublic class UploadX implements Task {}`,
        `${R}/src/main/java/a/tasks/UploadX.java`,
      ),
    ).toEqual({
      fqn: `${PKG}.tasks.UploadX`,
      name: 'UploadX',
      kind: 'tasks',
      file: `${R}/src/main/java/a/tasks/UploadX.java`,
      members: ['UploadX'],
      extends: false,
    });
    const f = featureSummary(goodAutomation()[0].content, 'f.feature');
    expect(f.tags).toEqual(['@HU7952558']);
    expect(f.scenarios).toEqual([
      { name: 'Massive upload with an invalid invoice is rejected', tags: ['@MassiveUploadRejected'] },
    ]);
  });
});

describe('Backend automatización · GitHub (Etapa 8)', () => {
  const post = (action: string, body: Record<string, unknown>) => ({
    method: 'POST',
    segments: ['automation', action],
    query: {},
    body,
  });

  it('sin token de GitHub responde 424 con la instrucción y no llama a GitHub', async () => {
    const { calls, env: e } = env(() => ({ body: {} }));
    await expectAsync(
      routeDevops(post('branch', { huId: 7952558, function: 'validación carga masiva' }), e),
    ).toBeRejectedWith(
      jasmine.objectContaining({ status: 424, message: jasmine.stringMatching(/conexión de GitHub/) }),
    );
    expect(calls.length).toBe(0);
  });

  it('crea la rama desde trunk con el nombre de la HU', async () => {
    const { calls, env: e } = env((url, method) => {
      if (url.endsWith('/git/ref/heads/feature/7952558_ValidacionCargaMasiva')) return { status: 404, body: {} };
      if (url.endsWith('/git/ref/heads/trunk')) return { body: { object: { sha: 'abc' } } };
      if (url.endsWith('/git/refs') && method === 'POST') return { body: {} };
      return { status: 500, body: {} };
    }, 'gh-token');
    const r = (await routeDevops(post('branch', { huId: 7952558, function: 'validación carga masiva' }), e)) as {
      branch: string;
      created: boolean;
    };
    expect(r).toEqual(
      jasmine.objectContaining({ branch: 'feature/7952558_ValidacionCargaMasiva', created: true }) as never,
    );
    const create = calls.find((c) => c.method === 'POST')!;
    expect(create.url).toBe('https://api.github.com/repos/cib-bancolombia/NU0139001_SAF_MR_Test/git/refs');
    expect(JSON.parse(create.body!)).toEqual({ ref: 'refs/heads/feature/7952558_ValidacionCargaMasiva', sha: 'abc' });
    expect(create.auth).toBe('Bearer gh-token');
  });

  it('rechaza ramas que no son feature/<HU>_<Funcion> y no escribe en trunk', async () => {
    const { calls, env: e } = env(() => ({ body: {} }), 'gh-token');
    for (const branch of ['trunk', 'feature/x', 'main', 'feature/7952558_minuscula']) {
      await expectAsync(routeDevops(post('pull-request', { branch, title: 't' }), e)).toBeRejectedWith(
        jasmine.objectContaining({ status: 400 }),
      );
    }
    expect(calls.length).toBe(0);
  });

  it('commit: valida en el servidor contra trunk y no sube nada si falla', async () => {
    const { calls, env: e } = env((url) => {
      if (url.includes('/_apis/build/definitions/17843')) {
        return {
          body: {
            repository: {
              type: 'GitHub',
              id: 'cib-bancolombia/NU0139001_SAF_MR_Test',
              properties: { connectedServiceId: 'se-1' },
            },
          },
        };
      }
      if (url.includes('/pathcontents')) {
        return url.includes(encodeURIComponent(`${R}/src`))
          ? { body: { value: [] } }
          : {
              body: {
                value: [{ path: `${R}/src/test/resources/features/initial_conditions_maintenance_creation.feature` }],
              },
            };
      }
      if (url.includes('/filecontents')) return { body: 'Feature: existente\n' };
      return { status: 500, body: {} };
    }, 'gh-token');
    await expectAsync(
      routeDevops(
        post('commit', {
          branch: 'feature/7952558_ValidacionCargaMasiva',
          message: 'm',
          files: [
            {
              path: `${R}/src/test/resources/features/initial_conditions_maintenance_creation.feature`,
              content: 'Feature: x',
            },
          ],
        }),
        { ...e, organization: 'org-commit' },
      ),
    ).toBeRejectedWith(
      jasmine.objectContaining({ status: 400, message: jasmine.stringMatching(/ya existe en la rama base/) }),
    );
    expect(calls.some((c) => c.url.startsWith('https://api.github.com'))).toBeFalse();
    expect(calls.every((c) => c.method === 'GET')).toBeTrue();
  });

  it('pull request siempre en borrador hacia trunk', async () => {
    const { calls, env: e } = env(
      () => ({ body: { number: 12, html_url: 'https://github.com/x/pull/12' } }),
      'gh-token',
    );
    const r = await routeDevops(
      post('pull-request', { branch: 'feature/7952558_ValidacionCargaMasiva', title: 'HU 7952558' }),
      e,
    );
    expect(r).toEqual(jasmine.objectContaining({ number: 12, draft: true, base: 'trunk' }) as never);
    expect(JSON.parse(calls[0].body!)).toEqual(
      jasmine.objectContaining({ head: 'feature/7952558_ValidacionCargaMasiva', base: 'trunk', draft: true }),
    );
  });
});

describe('Backend automatización · release de estabilización (Etapa 8)', () => {
  const definition = () => ({
    id: 16731,
    revision: 7,
    artifacts: [{ alias: '_NU0139001_SAF_MR_Test_ms_maintenance_test', isPrimary: true }],
    environments: [
      {
        id: 107849,
        name: 'E2E_SAF',
        deployPhases: [
          {
            workflowTasks: [
              {
                name: 'Download Build Artifacts',
                enabled: true,
                inputs: { definition: '17843', buildVersionToDownload: 'specific', buildId: '14579874' },
              },
              { name: 'gradlew build', enabled: true, inputs: {} },
            ],
          },
        ],
      },
    ],
  });

  it('fija el build de la rama, crea el release, RESTAURA la definición y despliega E2E_SAF', async () => {
    const puts: string[] = [];
    const { calls, env: e } = env((url, method, body) => {
      if (url.includes('/_apis/build/builds?')) {
        return {
          body: {
            value: [
              {
                id: 15000001,
                buildNumber: '7952558_ValidacionCargaMasiva.20261218.1',
                status: 'completed',
                result: 'partiallySucceeded',
                sourceBranch: 'refs/heads/feature/7952558_ValidacionCargaMasiva',
              },
            ],
          },
        };
      }
      if (url.includes('/release/definitions/16731') && method === 'GET') return { body: definition() };
      if (url.includes('/release/definitions?') && method === 'PUT') {
        puts.push(JSON.parse(body!).environments[0].deployPhases[0].workflowTasks[0].inputs.buildId);
        return { body: {} };
      }
      if (url.includes('/release/releases?') && method === 'POST') {
        return {
          body: { id: 2700000, name: 'Release-200', environments: [{ id: 99, definitionEnvironmentId: 107849 }] },
        };
      }
      if (url.includes('/release/releases/2700000/environments/99') && method === 'PATCH') return { body: {} };
      return { status: 500, body: {} };
    });
    const r = (await routeDevops(
      {
        method: 'POST',
        segments: ['automation', 'stabilize'],
        query: {},
        body: { branch: 'feature/7952558_ValidacionCargaMasiva' },
      },
      e,
    )) as { releaseId: number; previousBuildId: string; definitionRestored: boolean };
    expect(puts).toEqual(['15000001', '14579874']);
    expect(r).toEqual(
      jasmine.objectContaining({ releaseId: 2700000, previousBuildId: '14579874', definitionRestored: true }) as never,
    );
    const order = calls.filter((c) => c.method !== 'GET').map((c) => c.method);
    expect(order).toEqual(['PUT', 'POST', 'PUT', 'PATCH']);
    const created = JSON.parse(calls.find((c) => c.method === 'POST')!.body!);
    expect(created.artifacts).toEqual([
      {
        alias: '_NU0139001_SAF_MR_Test_ms_maintenance_test',
        instanceReference: { id: '15000001', name: '7952558_ValidacionCargaMasiva.20261218.1' },
      },
    ]);
    expect(JSON.parse(calls.find((c) => c.method === 'PATCH')!.body!).status).toBe('inProgress');
  });

  it('resultado sin id: toma la última corrida que sí se lanzó y la compara con la anterior', async () => {
    const release = (id: number, status: string) => ({
      id,
      name: `Release-${id}`,
      environments: [{ id: id * 10, definitionEnvironmentId: 107849, status, deploySteps: [] }],
    });
    const list = [release(3, 'notStarted'), release(1, 'succeeded'), release(2, 'rejected')];
    const { env: e } = env((url) => {
      if (url.includes('/release/releases?definitionId=16731')) return { body: { value: list } };
      const one = /\/release\/releases\/(\d+)/.exec(url);
      return one ? { body: list.find((r) => r.id === Number(one[1])) } : { status: 500, body: {} };
    });
    const r = (await routeDevops({ method: 'GET', segments: ['automation', 'result'], query: {} }, e)) as {
      releaseId: number;
      status: string;
      previous: { releaseId: number };
      recent: { releaseId: number }[];
    };
    expect([r.releaseId, r.status, r.previous.releaseId]).toEqual([2, 'rejected', 1]);
    expect(r.recent.map((x) => x.releaseId)).toEqual([2, 1]);

    const empty = env(() => ({ body: { value: [] } }));
    await expectAsync(
      routeDevops({ method: 'GET', segments: ['automation', 'result'], query: {} }, empty.env),
    ).toBeRejectedWith(jasmine.objectContaining({ status: 404 }));
  });

  it('no lanza si el build de la rama no compiló', async () => {
    const { calls, env: e } = env(() => ({
      body: { value: [{ id: 1, buildNumber: 'b', status: 'completed', result: 'failed' }] },
    }));
    await expectAsync(
      routeDevops(
        {
          method: 'POST',
          segments: ['automation', 'stabilize'],
          query: {},
          body: { branch: 'feature/7952558_ValidacionCargaMasiva' },
        },
        e,
      ),
    ).toBeRejectedWith(jasmine.objectContaining({ status: 409 }));
    expect(calls.every((c) => c.method === 'GET')).toBeTrue();
  });

  it('extrae las pruebas fallidas del log de Gradle y separa impacto nuevo de lo que ya fallaba', () => {
    const log = [
      '2026-12-18T10:00:00.0000000Z MaintenanceType > maintenance type PVT001 PASSED',
      '2026-12-18T10:00:01.0000000Z InitialConditionsMaintenanceCreation > Maintenance after total FAILED',
      '2026-12-18T10:00:02.0000000Z MassiveUploadValidation > Massive upload rejected FAILED',
      '2026-12-18T10:00:03.0000000Z > Task :test FAILED',
      '2026-12-18T10:00:04.0000000Z 63 tests completed, 2 failed',
    ].join('\n');
    const r = failedTestsIn(log);
    expect(r).toEqual({
      failed: [
        'InitialConditionsMaintenanceCreation > Maintenance after total',
        'MassiveUploadValidation > Massive upload rejected',
      ],
      total: 63,
      failedCount: 2,
    });
    expect(
      compareFailures(r.failed, ['InitialConditionsMaintenanceCreation > Maintenance after total', 'Old > gone']),
    ).toEqual({
      newFailures: ['MassiveUploadValidation > Massive upload rejected'],
      alreadyFailing: ['InitialConditionsMaintenanceCreation > Maintenance after total'],
      fixed: ['Old > gone'],
    });
  });
});

describe('Backend automatización · rutas del repo', () => {
  it('las rutas cortas son relativas al proyecto de automatización', () => {
    const config = automationConfig({});
    expect(validRepoPath('src/test/resources/features/x.feature', config)).toBe(
      `${R}/src/test/resources/features/x.feature`,
    );
    expect(validRepoPath('README.md', config)).toBe(`${R}/README.md`);
    expect(validRepoPath(`${R}/build.gradle`, config)).toBe(`${R}/build.gradle`);
    expect(validRepoPath(undefined, config)).toBe(R);
    expect(() => validRepoPath('../secreto', config)).toThrow();
  });
});

describe('Backend automatización · diagnóstico de GitHub', () => {
  it('sin token no llama a GitHub; con token informa si puede escribir y nunca devuelve el token', async () => {
    const none = env(() => ({ body: {} }));
    const r1 = await routeDevops({ method: 'GET', segments: ['automation', 'github'], query: {} }, none.env);
    expect(r1).toEqual(jasmine.objectContaining({ configured: false, canWrite: false }));
    expect(none.calls.length).toBe(0);
    const ok = env(
      () => ({ body: { full_name: 'cib/repo', default_branch: 'trunk', permissions: { push: true } } }),
      'ghp_x',
    );
    const r2 = await routeDevops({ method: 'GET', segments: ['automation', 'github'], query: {} }, ok.env);
    expect(r2).toEqual(jasmine.objectContaining({ configured: true, canRead: true, canWrite: true }));
    expect(JSON.stringify(r2)).not.toContain('ghp_x');
    expect(ok.calls.every((c) => c.method === 'GET')).toBeTrue();
    const sso = env(
      () => ({ status: 403, body: { message: 'Resource protected by organization SAML enforcement' } }),
      'ghp_x',
    );
    const r3 = await routeDevops({ method: 'GET', segments: ['automation', 'github'], query: {} }, sso.env);
    expect(JSON.stringify(r3)).toContain('SSO');
  });
});

describe('Backend automatización · token desde el entorno', () => {
  it('acepta nombres habituales y solo expone nombres, nunca valores', () => {
    expect(githubTokenFromEnv({ GITHUB_TOKEN: ' a ' }).token).toBe('a');
    expect(githubTokenFromEnv({ GH_TOKEN: 'b' }).token).toBe('b');
    const r = githubTokenFromEnv({ GITHUB_TOKEN_SAF: 'c', VERCEL_GIT_COMMIT_SHA: 'x', OTRA: 'y' });
    expect(r.token).toBeUndefined();
    expect(r.names).toEqual(['GITHUB_TOKEN_SAF']);
    expect(JSON.stringify(r)).not.toContain('"c"');
  });
});

describe('Backend automatización · corrida rápida (solo una etiqueta)', () => {
  type Task = { name: string; enabled?: boolean; inputs: Record<string, string> };
  type Vars = Record<string, { value?: string }>;
  const definition = (variables?: Vars) => ({
    id: 16731,
    environments: [
      {
        id: 107849,
        variables,
        deployPhases: [
          {
            workflowTasks: <Task[]>[
              { name: 'gradlew build', inputs: { wrapperScript: 'gradlew', tasks: 'clean test --info' } },
              { name: 'Serenity Report Upload', inputs: {} },
            ],
          },
        ],
      },
    ],
  });

  it('pasa la etiqueta a la JVM de las pruebas sin tocar tareas y la restauración deja todo igual', () => {
    const config = automationConfig({});
    const def = definition({ OTRA: { value: 'x' } });
    const before = JSON.stringify(def);
    const snapshot = applyQuickRun(def, config, '@HU7952558');
    expect(def.environments[0].variables!['JAVA_TOOL_OPTIONS'].value).toBe('-Dcucumber.filter.tags=@HU7952558');
    // Tareas intactas: el control del banco cancela releases que apagan los reportes.
    expect(def.environments[0].deployPhases[0].workflowTasks[0].inputs['tasks']).toBe('clean test --info');
    restoreQuickRun(def, config, snapshot);
    expect(JSON.stringify(def)).toBe(before);
  });

  it('no pisa una JAVA_TOOL_OPTIONS existente y solo acepta una etiqueta', () => {
    const config = automationConfig({});
    expect(() => applyQuickRun(definition({ JAVA_TOOL_OPTIONS: { value: '-Xss2m' } }), config, '@HU1')).toThrow();
    expect(cleanTag(' @HU7952558 ')).toBe('@HU7952558');
    expect(cleanTag(undefined)).toBeUndefined();
    expect(() => cleanTag('@A or @B')).toThrow();
    expect(() => cleanTag('HU1"; rm -rf /')).toThrow();
  });
});

describe('Automatización · build con solo la HU', () => {
  const get = (query: Record<string, string>) => ({ method: 'GET', segments: ['automation', 'builds'], query });

  it('busca la rama de la HU en GitHub y consulta sus builds', async () => {
    const { env: e, calls } = env((url) => {
      if (url.includes('/git/matching-refs/heads/feature/1234567_'))
        return { body: [{ ref: 'refs/heads/feature/1234567_Pagos' }, { ref: 'refs/heads/feature/1234567_Otra' }] };
      if (url.includes('/_apis/projects')) return { body: { value: [{ id: '1', name: 'Uno' }] } };
      return { body: { value: [{ id: 9, buildNumber: 'n9', status: 'completed', result: 'succeeded' }] } };
    }, 'token');
    const result = (await routeDevops(get({ huId: '1234567' }), e)) as { branch: string; otherBranches: string[] };
    expect(result.branch).toBe('feature/1234567_Pagos');
    expect(result.otherBranches).toEqual(['feature/1234567_Otra']);
    expect(calls.some((c) => c.url.includes(encodeURIComponent('refs/heads/feature/1234567_Pagos')))).toBeTrue();
  });

  it('si la HU no tiene rama, lo dice', async () => {
    const { env: e } = env(() => ({ body: [] }), 'token');
    await expectAsync(routeDevops(get({ huId: '1234567' }), e)).toBeRejectedWithError(
      /no tiene rama de automatización/,
    );
  });
});
