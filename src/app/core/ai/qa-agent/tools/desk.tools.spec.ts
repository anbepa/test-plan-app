import { executeTool } from '../../agent-kit/tool-definition';
import type { QaAzureWriter, QaHandoff, QaToolContext } from '../qa-agent.models';
import { deskFakes } from '../qa-agent.testing';
import { createQaToolRegistry, routeByKeywords } from '../qa-agent-tools';
import { addComment, attachFileToWorkItem } from './azure-explore.tools';
import { updateWorkItemFields, uploadRiskMatrix } from './azure-write.tools';
import {
  createTestRun,
  generateSerenityReport,
  listTestRuns,
  openEvidenceUpload,
  readTestRun,
  saveRunEvidence,
  updateTestResults,
} from './execution.tools';
import { exportScenarios, readPlanSections, updatePlanSections, updateRiskStrategy } from './plan-desk.tools';

function context(files = [{ name: 'evidencia.png', size: 2048, type: 'image/png', base64: 'AAAA' }]) {
  const desk = deskFakes(files);
  const azureWrite = jasmine.createSpyObj<QaAzureWriter>('azureWrite', ['attachFile', 'updateWorkItemFields']);
  const handoffs: QaHandoff[] = [];
  const ctx = {
    azure: {
      getWorkItem: async (id: number) => ({
        id,
        type: 'Plan Evidencia Pruebas',
        title: 'Plan de ejemplo',
        state: 'Active',
        tags: 'QA; Regresión',
        priority: '3',
        relations: [],
      }),
    },
    plans: { getPlan: async (id: string) => ({ id, title: 'Plan de la app' }) },
    scenarios: {
      planScenarios: async () => ({ huTitle: 'Saldo', cases: [{ title: 'Login' }, { title: 'Consulta' }] }),
    },
    azureWrite,
    ...desk,
    handoff: (h: QaHandoff) => handoffs.push(h),
  } as unknown as QaToolContext;
  return { ctx, azureWrite, handoffs, ...desk };
}

const RUN = {
  id: 'tr-abc',
  name: 'Regresión',
  status: 'In Progress',
  huId: '8104789',
  huTitle: 'Saldo',
  planId: 'p-1',
  planTitle: 'Plan',
  total: 2,
  completed: 1,
  executionId: 'exec_1',
};

describe('Agente de QA · registro de la fase 6', () => {
  it('registra las herramientas nuevas con su tipo y dominio', () => {
    const registry = createQaToolRegistry();
    const kind = (name: string) => registry.get(name)?.kind;
    expect(kind('update_plan_sections')).toBe('write');
    expect(kind('update_risk_strategy')).toBe('write');
    expect(kind('export_scenarios')).toBe('read');
    expect(kind('create_test_run')).toBe('write');
    expect(kind('update_test_results')).toBe('write');
    expect(kind('open_evidence_upload')).toBe('read');
    expect(kind('generate_serenity_report')).toBe('danger');
    expect(kind('attach_file_to_work_item')).toBe('write');
    expect(registry.get('list_test_runs')?.domain).toBe('ejecucion');
  });

  it('enruta pedidos de ejecución, evidencias y Serenity al dominio ejecucion', () => {
    expect(routeByKeywords('¿Cómo van mis test runs de la HU 8104789?')).toContain('ejecucion');
    expect(routeByKeywords('carga las evidencias de la ejecución')).toContain('ejecucion');
    expect(routeByKeywords('genera el reporte serenity')).toContain('ejecucion');
  });
});

describe('Agente de QA · herramientas del plan (secciones, riesgos, exportar)', () => {
  it('update_plan_sections muestra el antes → después sin guardar y luego guarda', async () => {
    const { ctx, planDesk } = context();
    planDesk.updateSections.and.resolveTo(['Estrategia: «a» → «b»']);
    const preview = await updatePlanSections.preview!({ plan_id: 'p-1', strategy: 'b' }, ctx);
    expect(planDesk.updateSections).toHaveBeenCalledWith('p-1', { strategy: 'b' }, true);
    expect(preview.map((p) => p.value)).toEqual(['Plan de la app', 'Estrategia: «a» → «b»']);
    const result = await executeTool(updatePlanSections, { plan_id: 'p-1', strategy: 'b' }, ctx);
    expect(planDesk.updateSections.calls.mostRecent().args).toEqual(['p-1', { strategy: 'b' }]);
    expect(result.ok).toBeTrue();
  });

  it('update_risk_strategy informa lo que falta', async () => {
    const { ctx, planDesk } = context();
    planDesk.updateRisk.and.resolveTo({ summary: 'Impacto 4', missing: ['Escenarios alternos'] });
    const preview = await updateRiskStrategy.preview!({ plan_id: 'p-1', impacto: 4 }, ctx);
    expect(preview.map((p) => p.label)).toEqual(['Plan', 'Resultado', 'Falta']);
    const result = await executeTool(updateRiskStrategy, { plan_id: 'p-1', impacto: 4 }, ctx);
    expect(String(result.ok && result.data)).toContain('Aún falta: Escenarios alternos');
  });

  it('update_risk_strategy rechaza un impacto fuera de 1-5', async () => {
    const { ctx } = context();
    const result = await executeTool(updateRiskStrategy, { plan_id: 'p-1', impacto: 9 }, ctx);
    expect(result.ok).toBeFalse();
  });

  it('update_risk_strategy solo acepta las probabilidades de la pantalla', async () => {
    const { ctx, planDesk } = context();
    planDesk.updateRisk.and.resolveTo({ summary: '', missing: [] });
    const wrong = await executeTool(updateRiskStrategy, { plan_id: 'p-1', probabilidad: 3 }, ctx);
    expect(!wrong.ok && wrong.error).toContain('25, 50, 75 o 100');
    expect((await executeTool(updateRiskStrategy, { plan_id: 'p-1', probabilidad: 75 }, ctx)).ok).toBeTrue();
  });

  it('read_plan_sections dice cuáles están vacías', async () => {
    const { ctx, planDesk } = context();
    planDesk.readSections.and.resolveTo([
      { label: 'Estrategia', text: 'Manual' },
      { label: 'Supuestos', text: '' },
    ]);
    const result = await executeTool(readPlanSections, { plan_id: 'p-1' }, ctx);
    expect(result.ok && result.data).toBe('## Estrategia\nManual\n\n## Supuestos\n(vacío)');
  });

  it('export_scenarios descarga en el formato pedido', async () => {
    const { ctx, planDesk } = context();
    planDesk.exportScenarios.and.resolveTo('Se descargó');
    await executeTool(exportScenarios, { plan_id: 'p-1', hu_id: '8104789', format: 'pdf' }, ctx);
    expect(planDesk.exportScenarios).toHaveBeenCalledWith('p-1', '8104789', 'pdf');
  });
});

describe('Agente de QA · herramientas de ejecución', () => {
  it('list_test_runs y read_test_run devuelven tablas', async () => {
    const { ctx, execution } = context();
    const lost = { ...RUN, id: 'tr-old', huId: 'f7be72e8-d9ca-4d0f-8528-373a6fb6876a' };
    execution.listRuns.and.resolveTo([{ ...RUN, createdAt: '2026-12-10T15:00:00Z', failed: 1 }, lost]);
    execution.getRun.and.resolveTo({
      ...RUN,
      cases: [{ n: 1, title: 'Login', status: 'failed', notes: 'error 500', evidences: 2 }],
    });
    const list = await executeTool(listTestRuns, {}, ctx);
    const table = String(list.ok && list.data);
    expect(table).toContain('TOTAL: 2 (In Progress: 2).');
    expect(table).toContain('| tr-abc | Regresión | 2026-12-10 |  | In Progress | 1/2 | 1 | 8104789 Saldo |');
    expect(table).toContain('(HU que ya no está en un plan) Saldo');
    const read = await executeTool(readTestRun, { run_id: 'tr-abc' }, ctx);
    expect(String(read.ok && read.data)).toContain('| CP1 | Login | Falló | 2 | error 500 |');
  });

  it('create_test_run pasa los escenarios elegidos', async () => {
    const { ctx, execution } = context();
    execution.createRun.and.resolveTo({ ...RUN, total: 1 });
    await executeTool(createTestRun, { plan_id: 'p-1', hu_id: '8104789', name: 'R1', cases: [2] }, ctx);
    expect(execution.createRun).toHaveBeenCalledWith(jasmine.objectContaining({ planId: 'p-1', cases: [2] }));
  });

  it('la tarjeta de create_test_run nombra el plan y los escenarios elegidos', async () => {
    const { ctx } = context();
    const args = { plan_id: 'p-1', hu_id: '8104789', name: 'R1', cases: [2] };
    expect(await createTestRun.preview!(args, ctx)).toEqual([
      { label: 'Plan', value: 'Plan de la app' },
      { label: 'Escenarios (1 de 2)', value: 'CP2. Consulta' },
    ]);
    await expectAsync(createTestRun.preview!({ ...args, cases: [9] }, ctx)).toBeRejectedWithError(/no existe CP9/);
  });

  it('update_test_results calcula los cambios sin guardar en la tarjeta', async () => {
    const { ctx, execution } = context();
    execution.updateResults.and.resolveTo({
      changes: ['CP1 Login: Pendiente → Pasó'],
      status: 'Completed',
      completed: 1,
      total: 1,
    });
    const args = { run_id: 'tr-abc', results: [{ case: 1, status: 'completed' as const }] };
    const preview = await updateTestResults.preview!(args, ctx);
    expect(execution.updateResults).toHaveBeenCalledWith('tr-abc', args.results, true);
    expect(preview[1].value).toBe('Completed · 1/1');
  });

  describe('save_run_evidence', () => {
    const png = { name: 'evidencia.png', size: 2048, type: 'image/png', base64: 'AAAA' };
    const log = { name: 'app.log', size: 900, type: '', base64: 'AAAA' };
    const pdf = { name: 'doc.pdf', size: 900, type: 'application/pdf', base64: 'AAAA' };
    const detail = {
      ...RUN,
      cases: [
        {
          n: 2,
          title: 'Consulta',
          status: 'pending' as const,
          steps: [
            { n: 1, action: 'Entrar', evidences: [] },
            { n: 2, action: 'Consultar el saldo', evidences: ['evidencia.png'] },
          ],
        },
      ],
    };
    const evidences = [
      { file_name: 'evidencia.png', case: 2, step: 2, description: 'Saldo en cero' },
      { file_name: 'app.log', case: 2, step: 1, from_line: 10, to_line: 12 },
    ];

    it('la tarjeta dice en qué escenario y paso queda cada archivo, y avisa si se repite', async () => {
      const { ctx, execution } = context([png, log]);
      execution.getRun.and.resolveTo(detail);
      execution.addEvidence.and.resolveTo({ saved: [], failed: [] });
      const rows = await saveRunEvidence.preview!({ run_id: 'tr-abc', evidences }, ctx);
      expect(rows[0].value).toContain('Regresión');
      expect(rows[1].value).toContain('CP2. Consulta\nPaso 2. Consultar el saldo\nDescripción: Saldo en cero');
      expect(rows[1].value).toContain('ya tiene una evidencia con el mismo nombre');
      expect(rows[2].label).toBe('app.log (1 KB · líneas 10 a 12)');
      expect(execution.addEvidence).toHaveBeenCalledWith('tr-abc', jasmine.any(Array), true);
    });

    it('al aprobar guarda, dice qué falló y deja el botón para abrir la ejecución', async () => {
      const { ctx, execution, handoffs } = context([png, log]);
      execution.addEvidence.and.resolveTo({ saved: ['CP2 · paso 2'], failed: ['CP2 · paso 1: sin red'] });
      execution.runHandoff.and.resolveTo({ label: 'Abrir', url: '/viewer/execute-plan', state: {} });
      const result = await executeTool(saveRunEvidence, { run_id: 'tr-abc', evidences }, ctx);
      expect(result.ok && result.data).toContain('1 de 2');
      expect(result.ok && result.data).toContain('NO se guardaron:\n- CP2 · paso 1: sin red');
      expect(execution.addEvidence.calls.mostRecent().args[1][1]).toEqual(
        jasmine.objectContaining({ kind: 'text', case: 2, step: 1, lines: { from: 10, to: 12 } }),
      );
      expect(handoffs.length).toBe(1);
    });

    it('no acepta formatos que el reporte no puede mostrar', async () => {
      const { ctx, execution } = context([pdf]);
      const args = { run_id: 'tr-abc', evidences: [{ file_name: 'doc.pdf', case: 1, step: 1 }] };
      const result = await executeTool(saveRunEvidence, args, ctx);
      expect(!result.ok && result.error).toContain('solo imágenes');
      expect(execution.addEvidence).not.toHaveBeenCalled();
    });

    it('read_test_run muestra los pasos de los escenarios pedidos', async () => {
      const { ctx, execution } = context();
      execution.getRun.and.resolveTo(detail);
      const read = await executeTool(readTestRun, { run_id: 'tr-abc', cases: [2, 9] }, ctx);
      expect(read.ok && read.data).toContain('2. Consultar el saldo [evidencias: evidencia.png]');
      expect(read.ok && read.data).toContain('CP9: no existe');
    });
  });

  it('open_evidence_upload entrega la pantalla preparada a la página', async () => {
    const { ctx, execution, handoffs } = context();
    execution.evidenceHandoff.and.resolveTo({
      label: 'Abrir',
      url: '/viewer/execute-plan',
      state: { evidencePlanId: '77' },
    });
    const result = await executeTool(openEvidenceUpload, { run_id: 'tr-abc', azure_test_plan_id: 77 }, ctx);
    expect(execution.evidenceHandoff).toHaveBeenCalledWith('tr-abc', 77);
    expect(handoffs.length).toBe(1);
    expect(result.ok).toBeTrue();
  });

  it('generate_serenity_report es peligrosa y delega en la ejecución', async () => {
    const { ctx, execution } = context();
    execution.generateSerenity.and.resolveTo('Reporte lanzado');
    expect(generateSerenityReport.kind).toBe('danger');
    const result = await executeTool(generateSerenityReport, { run_id: 'tr-abc' }, ctx);
    expect(result.ok && result.data).toBe('Reporte lanzado');
  });
});

describe('Agente de QA · adjuntar un archivo del chat', () => {
  it('la tarjeta muestra el tamaño y al aprobar se sube el contenido', async () => {
    const { ctx, azureWrite } = context();
    azureWrite.attachFile.and.resolveTo({ workItemId: 5, url: 'u' });
    const preview = await attachFileToWorkItem.preview!({ work_item_id: 5, file_name: 'evidencia.png' }, ctx);
    expect(preview[0].value).toContain('2 KB');
    expect(preview[1].value).toBe('Plan Evidencia Pruebas 5 «Plan de ejemplo» · Active');
    const result = await executeTool(attachFileToWorkItem, { work_item_id: 5, file_name: 'EVIDENCIA.png' }, ctx);
    expect(azureWrite.attachFile).toHaveBeenCalledWith(
      jasmine.objectContaining({ workItemId: 5, fileName: 'evidencia.png', base64: 'AAAA' }),
    );
    expect(result.ok).toBeTrue();
  });

  it('sin el archivo en el chat falla con un mensaje claro', async () => {
    const { ctx, azureWrite } = context([]);
    const result = await executeTool(attachFileToWorkItem, { work_item_id: 5, file_name: 'x.png' }, ctx);
    expect(result.ok).toBeFalse();
    expect(!result.ok && result.error).toContain('📎');
    expect(azureWrite.attachFile).not.toHaveBeenCalled();
  });
});

describe('Agente de QA · tarjetas de escritura en Azure', () => {
  it('update_work_item_fields muestra el valor actual y el nuevo', async () => {
    const { ctx } = context();
    const rows = await updateWorkItemFields.preview!({ work_item_id: 5, tags: 'QA', priority: '2' }, ctx);
    expect(rows[1].value).toBe('Etiquetas: QA; Regresión → QA\nPrioridad: 3 → 2');
  });

  it('acepta la prioridad como número y rechaza una fuera de 1-4', async () => {
    const { ctx, azureWrite } = context();
    azureWrite.updateWorkItemFields.and.resolveTo({ workItemId: 5, updated: ['Microsoft.VSTS.Common.Priority'] });
    const ok = await executeTool(updateWorkItemFields, { work_item_id: 5, priority: 2 }, ctx);
    expect(ok.ok).toBeTrue();
    expect(azureWrite.updateWorkItemFields).toHaveBeenCalledWith({
      workItemId: 5,
      fields: { 'Microsoft.VSTS.Common.Priority': '2' },
    });
    expect((await executeTool(updateWorkItemFields, { work_item_id: 5, priority: 9 }, ctx)).ok).toBeFalse();
  });

  it('si Azure no contesta, la tarjeta lo dice; si el work item no existe, no se muestra', async () => {
    const { ctx } = context();
    const read = (message: string) => ({
      ...ctx,
      azure: { getWorkItem: () => Promise.reject(new Error(message)) } as unknown as QaToolContext['azure'],
    });
    const slow = await addComment.preview!({ work_item_id: 5, text: 'Listo' }, read('Azure DevOps no respondió'));
    expect(slow[0].value).toContain('No se pudo leer el work item ahora');
    await expectAsync(addComment.preview!({ work_item_id: 5, text: 'Listo' }, read('No existe'))).toBeRejectedWithError(
      /no existe en Azure DevOps/,
    );
  });

  it('upload_risk_matrix no llega a la tarjeta si el plan no tiene estrategia de riesgos', async () => {
    const { ctx, planDesk } = context();
    planDesk.readSections.and.resolveTo([{ label: 'Estrategia de riesgos', text: '' }]);
    const args = { app_plan_id: 'p-1', azure_plan_id: 5 };
    await expectAsync(uploadRiskMatrix.preview!(args, ctx)).toBeRejectedWithError(/update_risk_strategy/);
  });
});

describe('Agente de QA · azure_api_get con listas grandes', () => {
  it('shapeList filtra elementos y deja solo los campos pedidos', async () => {
    const { shapeList } = await import('./azure-explore.tools');
    const data = {
      count: 3,
      value: [
        { name: 'NU1_SAF_front', isDisabled: false, project: { name: 'P' }, remoteUrl: 'x' },
        { name: 'otro', isDisabled: false },
        { name: 'NU2_SAF_LFS', isDisabled: true, project: { name: 'P' } },
      ],
    };
    expect(shapeList(data, ['name', 'isDisabled', 'project.name'], 'saf') as object).toEqual({
      count: 2,
      total: 3,
      value: [
        { name: 'NU1_SAF_front', isDisabled: false, 'project.name': 'P' },
        {
          name: 'NU2_SAF_LFS',
          isDisabled: true,
          'project.name': 'P',
          estado: jasmine.stringContaining('DESHABILITADO'),
        },
      ],
    });
    // Un repo deshabilitado lo dice aunque no se pida ese campo.
    expect(shapeList([{ name: 'a', isDisabled: true }, { name: 'b' }], ['name'])).toEqual(
      jasmine.objectContaining({
        value: [{ name: 'a', estado: jasmine.stringContaining('DESHABILITADO') }, { name: 'b' }],
      }),
    );
    expect(shapeList(data)).toBe(data);
    expect(shapeList({ id: 1 }, ['id'])).toEqual({ id: 1 });
  });
});

describe('Agente de QA · tarjeta de aprobación', () => {
  it('oculta los argumentos internos y muestra la vista previa a todo el ancho', async () => {
    const { pendingActionsFor } = await import('../qa-agent-calls');
    const registry = createQaToolRegistry();
    const scenarios = { draft: () => ({ huId: '81', cases: [{ title: 'Login', steps: [] }] }) };
    const ctx = { ...context().ctx, scenarios } as unknown as QaToolContext;
    const [action] = await pendingActionsFor(
      { registry, toolCtx: ctx, invalidWrites: new Map() },
      [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'save_test_plan', arguments: '{"draft_ids":["B2"],"title":"Plan X"}' },
        },
      ],
      ['plan'],
    );
    expect(action.details.map((d) => d.label)).toEqual(['Nombre del plan', 'HU 81 · 1 escenarios']);
    expect(action.details[1].block).toBeTrue();
    expect(action.args).toEqual(jasmine.objectContaining({ draft_ids: ['B2'] }));
  });
});
