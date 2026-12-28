import { executeTool } from '../../agent-kit/tool-definition';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { budgetFor, needsWriteNudge } from '../qa-agent-graph';
import { QA_AGENT_BUDGET, QA_AGENT_PROMPTS } from '@core/config/qa-agent-prompts.config';
import { deskFakes } from '../qa-agent.testing';
import type { QaAutomationValidation, QaToolContext } from '../qa-agent.models';
import { cleanDomains, createQaToolRegistry, routeByKeywords } from '../qa-agent-tools';
import {
  AUTOMATION_DOMAIN,
  automationBuildStatus,
  automationOverview,
  commitAutomation,
  describeStabilization,
  readAutomationFile,
  runStabilizationTool,
  validateAutomationTool,
} from './automation.tools';

const VALID: QaAutomationValidation = {
  base: 'trunk',
  ok: true,
  errors: [],
  warnings: ['Recuerda el SQL de datos'],
  summary: { files: 2, features: 1, scenarios: 2, steps: 6, newStepDefinitions: 1 },
};

function context() {
  const fakes = deskFakes();
  return { automation: fakes.automation, ctx: fakes as unknown as QaToolContext };
}

const FEATURE = { path: 'src/test/resources/features/x.feature', content: '@HU7952558\nFeature: X' };

describe('automatización · herramientas', () => {
  it('el registro expone el dominio y el enrutador lo reconoce', () => {
    const registry = createQaToolRegistry();
    expect(registry.domains()).toContain(AUTOMATION_DOMAIN);
    expect(registry.forDomains([AUTOMATION_DOMAIN]).map((t) => t.name)).toEqual(
      jasmine.arrayContaining(['automation_overview', 'validate_automation', 'commit_automation', 'run_stabilization']),
    );
    expect(routeByKeywords('automatiza la HU 7952558 con screenplay')).toContain(AUTOMATION_DOMAIN);
    expect(routeByKeywords('recupera el borrador y agrega el @Before con la semilla')).toContain(AUTOMATION_DOMAIN);
    expect(cleanDomains([AUTOMATION_DOMAIN])).toEqual([AUTOMATION_DOMAIN]);
  });

  it('las acciones que escriben son peligrosas; las de lectura no', () => {
    expect(commitAutomation.kind).toBe('danger');
    expect(runStabilizationTool.kind).toBe('danger');
    expect(validateAutomationTool.kind).toBe('read');
    expect(commitAutomation.hiddenArgs).toContain('files');
  });

  it('resume el índice del repositorio', async () => {
    const { automation, ctx } = context();
    automation.automationIndex.and.resolveTo({
      repo: 'org/repo',
      ref: 'trunk',
      root: 'root',
      files: ['a', 'b'],
      steps: [{ keyword: 'When', expression: 'the user approves the maintenance execution', file: 'S.java' }],
      classes: [{ fqn: 'co.x.tasks.Upload', name: 'Upload', kind: 'class', file: 'Upload.java' }],
      features: [{ file: 'f.feature', name: 'F', tags: ['@E2E'], scenarios: [{ name: 's', tags: ['@S1'] }] }],
      runners: [{ file: 'R.java', resource: 'features/f.feature' }],
    });
    const r = await executeTool(automationOverview, {}, ctx);
    expect(r.ok).toBeTrue();
    expect(JSON.stringify(r)).toContain('the user approves the maintenance execution');
  });

  it('lee archivos con números de línea y rango', async () => {
    const { automation, ctx } = context();
    automation.automationFile.and.resolveTo({ path: 'README.md', ref: 'trunk', lines: 3, content: 'uno\ndos\ntres' });
    const r = await executeTool(readAutomationFile, { file: 'README.md', start_line: 2, end_line: 3 }, ctx);
    expect(r.ok && (r.data as string)).toContain('2: dos\n3: tres');
    expect(r.ok && (r.data as string)).not.toContain('1: uno');
  });

  it('valida con la HU y rechaza ramas mal formadas', async () => {
    const { automation, ctx } = context();
    automation.validateAutomation.and.resolveTo(VALID);
    const ok = await executeTool(validateAutomationTool, { hu_id: 7952558, files: [FEATURE] }, ctx);
    expect(ok.ok).toBeTrue();
    expect(automation.validateAutomation).toHaveBeenCalledWith([FEATURE], 7952558);
    const bad = await executeTool(automationBuildStatus, { branch: 'feature/x' }, ctx);
    expect(bad.ok).toBeFalse();
    expect(automation.automationBuilds).not.toHaveBeenCalled();
  });

  it('el build se consulta con solo la HU y dice de qué rama es', async () => {
    const { automation, ctx } = context();
    const branch = 'feature/7952558_ValidacionCargaMasiva';
    automation.automationBuilds.and.resolveTo({ branch, otherBranches: ['feature/7952558_Otra'], builds: [] });
    const r = await executeTool(automationBuildStatus, { hu_id: '7952558' }, ctx);
    expect(automation.automationBuilds).toHaveBeenCalledWith({ huId: 7952558 });
    expect(r.ok && String(r.data)).toContain(`Aún no hay builds de ${branch}`);
    expect(r.ok && String(r.data)).toContain('Otras ramas de la HU: feature/7952558_Otra');
    expect((await executeTool(automationBuildStatus, {}, ctx)).ok).toBeFalse();
  });

  it('la vista previa del commit valida y muestra los archivos', async () => {
    const { automation, ctx } = context();
    automation.validateAutomation.and.resolveTo({ ...VALID, ok: false, errors: ['Paso sin step definition'] });
    const preview = await commitAutomation.preview!(
      { branch: 'feature/7952558_ValidacionCargaMasiva', hu_id: 7952558, message: 'Automatiza HU', files: [FEATURE] },
      ctx,
    );
    const text = JSON.stringify(preview);
    expect(text).toContain('Paso sin step definition');
    expect(text).toContain('+ src/test/resources/features/x.feature');
  });

  it('describe la estabilización con fallos nuevos y previos', () => {
    const text = describeStabilization({
      releaseId: 9,
      finished: true,
      status: 'rejected',
      current: { failed: ['A > nuevo FAILED', 'B > viejo FAILED'], total: 60, failedCount: 2 },
      previous: { releaseId: 8, failed: ['B > viejo FAILED'] },
      comparison: { newFailures: ['A > nuevo FAILED'], alreadyFailing: ['B > viejo FAILED'], fixed: [] },
    });
    expect(text).toContain('A > nuevo FAILED');
    expect(text).toContain('B > viejo FAILED');
  });

  it('una corrida que no ejecutó pruebas no se reporta como «sin fallos», ni sirve para comparar', () => {
    const failed = { taskStatus: 'failed', failed: [] };
    const comparison = { newFailures: [], alreadyFailing: [], fixed: ['B > viejo FAILED'] };
    const noTests = describeStabilization({
      releaseId: 9,
      finished: true,
      current: failed,
      previous: { releaseId: 8, failed: ['B > viejo FAILED'] },
      comparison,
      recent: [{ releaseId: 7, releaseName: 'Release-7', status: 'rejected', createdOn: '2026-12-10T15:00:00Z' }],
    });
    expect(noTests).toContain('no llegó a ejecutar pruebas (tarea gradle: failed)');
    expect(noTests).not.toContain('Sin fallos nuevos');
    expect(noTests).not.toContain('ahora pasan');
    expect(noTests).toContain('- 7 Release-7 · 2026-12-10 · rejected');

    const previousEmpty = describeStabilization({
      releaseId: 9,
      finished: true,
      current: { failed: ['A FAILED'], total: 60, failedCount: 1 },
      previous: { releaseId: 8, ...failed },
      comparison: { newFailures: ['A FAILED'], alreadyFailing: [], fixed: [] },
    });
    expect(previousEmpty).toContain('no sirve para comparar');
    expect(previousEmpty).not.toContain('NUEVOS');
    expect(previousEmpty).toContain('- A FAILED');
  });

  it('con todo en verde Gradle no imprime el total: cuenta como ejecutada', () => {
    const text = describeStabilization({
      releaseId: 9,
      finished: true,
      current: { taskStatus: 'succeeded', failed: [] },
      previous: { releaseId: 8, failed: [], total: 60 },
      comparison: { newFailures: [], alreadyFailing: [], fixed: [] },
    });
    expect(text).toContain('Pruebas: ninguna falló');
    expect(text).toContain('Sin fallos nuevos');
  });
});

describe('automatización · presupuesto', () => {
  it('el dominio automatizacion tiene más pasos, salida y tiempo que una consulta', () => {
    const normal = budgetFor(['azure']);
    const auto = budgetFor(['automatizacion', 'azure']);
    expect(normal.steps).toBe(QA_AGENT_BUDGET.maxSteps);
    expect(auto.steps).toBeGreaterThan(normal.steps);
    expect(auto.chars).toBeGreaterThan(normal.chars);
    expect(auto.ms).toBeGreaterThan(normal.ms);
  });
});

describe('automatización · empujón para escribir', () => {
  const ai = (name: string) => new AIMessage({ content: '', tool_calls: [{ id: '1', name, args: {} }] });
  it('pasado un tercio del presupuesto sin validar, pide escribir; una sola vez y solo al automatizar', () => {
    const third = Math.ceil(QA_AGENT_BUDGET.automationSteps / 3);
    const read = ai('read_automation_file');
    const reading = { domains: ['automatizacion'], messages: [read, read, read] };
    expect(needsWriteNudge(reading, third - 1)).toBeFalse();
    expect(needsWriteNudge(reading, third)).toBeTrue();
    expect(needsWriteNudge({ domains: ['azure'], messages: [] }, 20)).toBeFalse();
    const validated = [...reading.messages, ai('validate_automation')];
    expect(needsWriteNudge({ domains: ['automatizacion'], messages: validated }, third)).toBeFalse();
    // Preguntar por un build o abrir un PR no es escribir una automatización.
    const status = [ai('automation_build_status'), ai('inspect_pipeline'), ai('get_build_log')];
    expect(needsWriteNudge({ domains: ['automatizacion'], messages: status }, third)).toBeFalse();
    const nudged = [...reading.messages, new HumanMessage(QA_AGENT_PROMPTS.AUTOMATION_WRITE_NOW)];
    expect(needsWriteNudge({ domains: ['automatizacion'], messages: nudged }, third + 2)).toBeFalse();
  });
});
