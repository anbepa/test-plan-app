import { executeTool } from '../../agent-kit/tool-definition';
import type { QaAzureReader, QaPipelineDiagnosis, QaToolContext } from '../qa-agent.models';
import { azureApiGet, compactJson, addComment, queryWorkItems } from './azure-explore.tools';
import { getBuildLog, inspectPipeline, parsePipelineUrl, readRepoFile } from './pipeline.tools';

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
  ]);
  const azureWrite = jasmine.createSpyObj('azureWrite', ['updateWorkItemFields']);
  return { azure, azureWrite, c: { azure, azureWrite } as unknown as QaToolContext };
}

describe('pipelines · parsePipelineUrl', () => {
  it('entiende URLs de ejecución, de pipeline y de la API', () => {
    expect(parsePipelineUrl('https://dev.azure.com/org/Mi%20Proyecto/_build/results?buildId=123&view=logs')).toEqual({
      project: 'Mi Proyecto',
      buildId: 123,
      definitionId: undefined,
    });
    expect(parsePipelineUrl('https://org.visualstudio.com/P/_build?definitionId=42')).toEqual({
      project: 'P',
      buildId: undefined,
      definitionId: 42,
    });
    expect(parsePipelineUrl('https://dev.azure.com/org/P/_apis/pipelines/42/runs/900')).toEqual({
      project: 'P',
      buildId: 900,
      definitionId: 42,
    });
  });

  it('rechaza URLs ajenas, de Release o sin ids', () => {
    expect(() => parsePipelineUrl('https://github.com/x/_build?buildId=1')).toThrowError(/no es de Azure/);
    expect(() => parsePipelineUrl('https://dev.azure.com/org/P/_releaseProgress?releaseId=1')).toThrowError(/Release/);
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
    azure.queryWorkItems.and.resolveTo([{ id: 7, title: 'Bug login', type: 'Bug', state: 'Active' }]);
    const result = await executeTool(queryWorkItems, { wiql: 'SELECT [System.Id] FROM WorkItems' }, c);
    expect(result.ok && String(result.data)).toContain('| 7 | Bug | Active | Bug login |');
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
