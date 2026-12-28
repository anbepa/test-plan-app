import { executeTool } from '../../agent-kit/tool-definition';
import type { QaAzureReader, QaPipelineDiagnosis, QaToolContext } from '../qa-agent.models';
import { azureApiGet, compactJson, addComment, queryWorkItems } from './azure-explore.tools';
import {
  getBuildLog,
  getReleaseLog,
  inspectPipeline,
  parsePipelineUrl,
  pipelineRuns,
  readRepoFile,
} from './pipeline.tools';

const DIAGNOSIS: QaPipelineDiagnosis = {
  project: 'Proyecto',
  build: {
    id: 55,
    number: '20261218.1',
    status: 'completed',
    result: 'failed',
    branch: 'refs/heads/main',
    pipeline: { id: 3, name: 'QA-E2E' },
  },
  yamlFile: '/azure-pipelines.yml',
  stages: [{ name: 'E2E', result: 'failed' }],
  failedSteps: [
    {
      name: 'Maven test',
      job: 'Serenity',
      result: 'failed',
      logId: 9,
      errors: ['Tests failed: 3'],
      logTail: 'BUILD FAILURE',
    },
  ],
  warnings: [],
};

function ctx() {
  const azure = jasmine.createSpyObj<QaAzureReader>('azure', [
    'apiGet',
    'queryWorkItems',
    'pipelineRun',
    'pipelineRuns',
    'releaseRun',
    'releaseRuns',
    'releaseLog',
  ]);
  const azureWrite = jasmine.createSpyObj('azureWrite', ['updateWorkItemFields']);
  return { azure, azureWrite, c: { azure, azureWrite } as unknown as QaToolContext };
}

describe('pipelines · parsePipelineUrl', () => {
  it('entiende URLs de ejecución, de pipeline y de la API', () => {
    const run = parsePipelineUrl('https://dev.azure.com/org/Mi%20Proyecto/_build/results?buildId=123&view=logs');
    expect(run).toEqual(jasmine.objectContaining({ kind: 'build', project: 'Mi Proyecto', buildId: 123 }));
    expect(run.definitionId).toBeUndefined();
    const pipeline = parsePipelineUrl('https://org.visualstudio.com/P/_build?definitionId=42');
    expect(pipeline).toEqual(jasmine.objectContaining({ kind: 'build', project: 'P', definitionId: 42 }));
    expect(pipeline.buildId).toBeUndefined();
    expect(parsePipelineUrl('https://dev.azure.com/org/P/_apis/pipelines/42/runs/900')).toEqual(
      jasmine.objectContaining({ kind: 'build', project: 'P', buildId: 900, definitionId: 42 }),
    );
  });

  it('entiende pipelines clásicos de Release (definición, release y API vsrm)', () => {
    const p = 'https://dev.azure.com/org/Vicepresidencia%20Servicios%20de%20Tecnolog%C3%ADa';
    expect(parsePipelineUrl(`${p}/_release?_a=releases&view=mine&definitionId=42727`)).toEqual({
      kind: 'release',
      project: 'Vicepresidencia Servicios de Tecnología',
      releaseId: undefined,
      environmentId: undefined,
      definitionId: 42727,
    });
    expect(parsePipelineUrl(`${p}/_releaseProgress?_a=release-pipeline-progress&releaseId=901`).releaseId).toBe(901);
    expect(parsePipelineUrl('https://vsrm.dev.azure.com/org/P/_apis/release/releases/77')).toEqual(
      jasmine.objectContaining({ kind: 'release', project: 'P', releaseId: 77 }),
    );
    expect(() => parsePipelineUrl(`${p}/_release`)).toThrowError(/releaseId/);
  });

  it('acepta URLs por el proxy corporativo .mcas.ms y toma el environmentId de los logs del ambiente', () => {
    const url =
      'https://grupobancolombia.visualstudio.com.mcas.ms/Vicepresidencia%20Servicios%20de%20Tecnolog%C3%ADa/_releaseProgress?_a=release-environment-logs&releaseId=2673102&environmentId=18506774';
    expect(parsePipelineUrl(url)).toEqual(
      jasmine.objectContaining({
        kind: 'release',
        project: 'Vicepresidencia Servicios de Tecnología',
        releaseId: 2673102,
        environmentId: 18506774,
      }),
    );
    expect(parsePipelineUrl('https://dev.azure.com.mcas.ms/org/P/_build/results?buildId=5').buildId).toBe(5);
    expect(() => parsePipelineUrl('https://ejemplo.mcas.ms/P/_build/results?buildId=5')).toThrowError(/Azure DevOps/);
  });

  it('rechaza URLs ajenas o sin ids', () => {
    expect(() => parsePipelineUrl('https://github.com/x/_build?buildId=1')).toThrowError(/no es de Azure/);
    expect(() => parsePipelineUrl('https://dev.azure.com/org/P/_build')).toThrowError(/buildId/);
    expect(() => parsePipelineUrl('no es url')).toThrowError(/URL válida/);
  });
});

describe('pipelines · herramientas', () => {
  it('inspect_pipeline con URL de ejecución muestra el paso fallido, el error y el log', async () => {
    const { azure, c } = ctx();
    azure.pipelineRun.and.resolveTo(DIAGNOSIS);
    const result = await executeTool(
      inspectPipeline,
      { url: 'https://dev.azure.com/org/Proyecto/_build/results?buildId=55' },
      c,
    );
    expect(azure.pipelineRun).toHaveBeenCalledWith(55, 'Proyecto');
    const text = result.ok ? String(result.data) : '';
    expect(text).toContain('Serenity › Maven test');
    expect(text).toContain('Tests failed: 3');
    expect(text).toContain('BUILD FAILURE');
    expect(text).toContain('YAML: /azure-pipelines.yml');
  });

  it('inspect_pipeline con URL del pipeline revisa la última ejecución', async () => {
    const { azure, c } = ctx();
    azure.pipelineRuns.and.resolveTo({
      project: 'P',
      builds: [
        { id: 77, result: 'failed' },
        { id: 70, result: 'succeeded' },
      ],
    });
    azure.pipelineRun.and.resolveTo(DIAGNOSIS);
    const result = await executeTool(inspectPipeline, { url: 'https://dev.azure.com/org/P/_build?definitionId=42' }, c);
    expect(azure.pipelineRuns).toHaveBeenCalledWith({ definitionId: 42, top: 8, project: 'P' });
    expect(azure.pipelineRun).toHaveBeenCalledWith(77, 'P');
    expect(result.ok && String(result.data)).toContain('Ejecuciones recientes');
  });

  it('list_pipeline_runs filtra lo del usuario y avisa si un proyecto no respondió', async () => {
    const { azure, c } = ctx();
    azure.pipelineRuns.and.resolveTo({ project: 'A, B', unavailable: ['B'], builds: [{ id: 7, result: 'failed' }] });
    const result = await executeTool(pipelineRuns, { result: 'failed', days: 7, mine: true }, c);
    expect(azure.pipelineRuns).toHaveBeenCalledWith(
      jasmine.objectContaining({ result: 'failed', days: 7, mine: true, top: 10 }),
    );
    const text = result.ok ? String(result.data) : '';
    expect(text).toContain('solo las que lanzó el usuario');
    expect(text).toContain('no respondió B');
  });

  it('inspect_pipeline con URL de Release revisa el último release y muestra la tarea fallida', async () => {
    const { azure, c } = ctx();
    azure.pipelineRuns.and.resolveTo({ project: 'P', builds: [] });
    azure.releaseRuns.and.resolveTo({
      project: 'P',
      releases: [
        { id: 901, name: 'Release-12', status: 'active', environments: [{ name: 'E2E', status: 'rejected' }] },
      ],
    });
    azure.releaseRun.and.resolveTo({
      project: 'P',
      release: { id: 901, name: 'Release-12', environments: [], pipeline: { id: 42727, name: 'SAF_MR_Test' } },
      environments: [{ name: 'E2E', status: 'rejected', failed: true }],
      failedSteps: [
        {
          environment: 'E2E',
          job: 'Agent job',
          name: 'Serenity',
          result: 'failed',
          errors: ['exit code 1'],
          logTail: 'FAILURE',
        },
      ],
    });
    const result = await executeTool(
      inspectPipeline,
      { url: 'https://dev.azure.com/org/P/_release?definitionId=42727' },
      c,
    );
    expect(azure.pipelineRuns).not.toHaveBeenCalled();
    expect(azure.releaseRuns).toHaveBeenCalledWith({ definitionId: 42727, top: 8, project: 'P' });
    expect(azure.releaseRun).toHaveBeenCalledWith(901, 'P');
    const text = result.ok ? String(result.data) : '';
    expect(text).toContain('E2E › Agent job › Serenity');
    expect(text).toContain('exit code 1');
  });

  it('inspect_pipeline con URL de logs de un ambiente: enfoca el ambiente y muestra las líneas de error de todo el log', async () => {
    const { azure, c } = ctx();
    azure.releaseRun.and.resolveTo({
      project: 'Vicepresidencia Servicios de Tecnología',
      release: { id: 2673102, name: 'Release-141', environments: [] },
      environments: [{ id: 18506774, name: 'DEV', status: 'rejected', failed: true }],
      focusEnvironmentId: 18506774,
      failedSteps: [
        {
          environment: 'DEV',
          environmentId: 18506774,
          phaseId: 70,
          taskId: 9,
          name: 'Gradle',
          result: 'failed',
          errors: ['Error: The process failed with exit code 1'],
          logHighlights: '— líneas 400-410 —\n> Task :test FAILED\n12 tests completed, 3 failed',
          logTail: 'fin',
          logLines: 709,
        },
      ],
      tasks: [
        { environment: 'DEV', environmentId: 18506774, phaseId: 70, taskId: 9, name: 'Gradle', status: 'failed' },
      ],
    });
    const result = await executeTool(
      inspectPipeline,
      {
        url: 'https://grupobancolombia.visualstudio.com.mcas.ms/Vicepresidencia%20Servicios%20de%20Tecnolog%C3%ADa/_releaseProgress?_a=release-environment-logs&releaseId=2673102&environmentId=18506774',
      },
      c,
    );
    expect(azure.releaseRun).toHaveBeenCalledWith(2673102, 'Vicepresidencia Servicios de Tecnología', 18506774);
    const text = result.ok ? String(result.data) : '';
    expect(text).toContain('← el de la URL');
    expect(text).toContain('Líneas de error encontradas en todo el log');
    expect(text).toContain('12 tests completed, 3 failed');
    expect(text).toContain('environment_id 18506774, phase_id 70, task_id 9');
    expect(text).toContain('| DEV | Gradle | failed | 18506774 | 70 | 9 |');
  });

  it('get_release_log busca en el log completo de una tarea de Release', async () => {
    const { azure, c } = ctx();
    azure.releaseLog.and.resolveTo({ project: 'P', totalLines: 709, text: '> Task :test FAILED' });
    const result = await executeTool(
      getReleaseLog,
      { release_id: 901, environment_id: 5, phase_id: 7, task_id: 9, grep: 'FAILED', project: 'P' },
      c,
    );
    expect(azure.releaseLog).toHaveBeenCalledWith(901, {
      environmentId: 5,
      phaseId: 7,
      taskId: 9,
      grep: 'FAILED',
      start: undefined,
      end: undefined,
      project: 'P',
    });
    expect(result.ok && String(result.data)).toContain('709 líneas · búsqueda «FAILED»');
    expect(getReleaseLog.kind).toBe('read');
  });

  it('inspect_pipeline solo con definition_id: si no hay builds busca como Release', async () => {
    const { azure, c } = ctx();
    azure.pipelineRuns.and.resolveTo({ project: 'P', builds: [] });
    azure.releaseRuns.and.resolveTo({ project: 'P', releases: [] });
    const result = await executeTool(inspectPipeline, { definition_id: 42727, project: 'P' }, c);
    expect(azure.releaseRuns).toHaveBeenCalled();
    expect(result.ok && String(result.data)).toContain('ni de build ni de Release');
  });

  it('inspect_pipeline: si el modelo supone que es de build, igual busca como Release; con la URL de un build no', async () => {
    const { azure, c } = ctx();
    azure.pipelineRuns.and.resolveTo({ project: 'P', builds: [] });
    azure.releaseRuns.and.resolveTo({ project: 'P', releases: [] });
    await executeTool(inspectPipeline, { definition_id: 42727, kind: 'build' }, c);
    expect(azure.releaseRuns).toHaveBeenCalledTimes(1);
    await executeTool(inspectPipeline, { url: 'https://dev.azure.com/org/P/_build?definitionId=42' }, c);
    expect(azure.releaseRuns).toHaveBeenCalledTimes(1);
  });

  it('inspect_pipeline: si la ejecución no existe, sugiere que el número puede ser el del pipeline', async () => {
    const { azure, c } = ctx();
    azure.pipelineRun.and.rejectWith(new Error('Recurso no encontrado en Azure DevOps.'));
    const result = await executeTool(inspectPipeline, { build_id: 42727 }, c);
    expect(result.ok).toBeFalse();
    expect(JSON.stringify(result)).toContain('usa definition_id');
  });

  it('inspect_pipeline sin datos no llama a Azure', async () => {
    const { azure, c } = ctx();
    const result = await executeTool(inspectPipeline, {}, c);
    expect(result.ok).toBeFalse();
    expect(azure.pipelineRun).not.toHaveBeenCalled();
  });

  it('get_build_log arma la ruta del log con el rango', async () => {
    const { azure, c } = ctx();
    azure.apiGet.and.resolveTo({ value: ['a', 'b'] });
    const result = await executeTool(
      getBuildLog,
      { build_id: 55, log_id: 9, project: 'Mi Proyecto', start_line: 10 },
      c,
    );
    expect(azure.apiGet).toHaveBeenCalledWith('Mi%20Proyecto/_apis/build/builds/55/logs/9?startLine=10');
    expect(result).toEqual({ ok: true, data: 'a\nb' });
  });

  it('read_repo_file lee el YAML en un commit', async () => {
    const { azure, c } = ctx();
    azure.apiGet.and.resolveTo({ content: 'trigger: none' });
    const sha = 'a'.repeat(40);
    const result = await executeTool(
      readRepoFile,
      { project: 'P', repository: 'repo', path: '/azure-pipelines.yml', version: sha },
      c,
    );
    const route = azure.apiGet.calls.mostRecent().args[0];
    expect(route).toContain('P/_apis/git/repositories/repo/items?path=%2Fazure-pipelines.yml');
    expect(route).toContain('versionDescriptor.versionType=commit');
    expect(result).toEqual({ ok: true, data: 'trigger: none' });
  });
});

describe('azure · herramientas generales', () => {
  it('compactJson quita _links y recorta', () => {
    expect(compactJson({ a: 1, _links: { x: 1 } })).toBe('{"a":1}');
    expect(compactJson({ t: 'x'.repeat(50) }, 20)).toContain('[recortado');
  });

  it('azure_api_get devuelve el JSON de la ruta pedida', async () => {
    const { azure, c } = ctx();
    azure.apiGet.and.resolveTo({ count: 1, value: [{ text: 'hola' }] });
    const result = await executeTool(azureApiGet, { route: 'P/_apis/wit/workItems/1/comments' }, c);
    expect(result).toEqual({ ok: true, data: '{"count":1,"value":[{"text":"hola"}]}' });
  });

  it('query_work_items muestra una tabla', async () => {
    const { azure, c } = ctx();
    azure.queryWorkItems.and.resolveTo({
      items: [{ id: 7, title: 'Bug login', type: 'Bug', state: 'Active' }],
      total: 143,
      byState: { Resolved: 43, Closed: 100 },
      note: 'Ruta usada: X.',
    });
    const result = await executeTool(queryWorkItems, { wiql: 'SELECT [System.Id] FROM WorkItems', top: 4 }, c);
    expect(azure.queryWorkItems.calls.mostRecent().args[1]).toBe(20);
    expect(result.ok && String(result.data)).toContain('| 7 | Bug | Active | Bug login |');
    expect(result.ok && String(result.data)).toContain(
      'TOTAL: 143 (Closed: 100, Resolved: 43). La tabla muestra solo 1: para contar usa el TOTAL. Ruta usada: X.',
    );
  });

  it('add_comment escribe en la discusión (System.History)', async () => {
    const { azureWrite, c } = ctx();
    azureWrite.updateWorkItemFields.and.resolveTo({ workItemId: 5, updated: ['System.History'] });
    await executeTool(addComment, { work_item_id: '5', text: 'Validado en QA' }, c);
    expect(azureWrite.updateWorkItemFields).toHaveBeenCalledWith({
      workItemId: 5,
      fields: { 'System.History': 'Validado en QA' },
    });
    expect(addComment.kind).toBe('write');
  });
});
