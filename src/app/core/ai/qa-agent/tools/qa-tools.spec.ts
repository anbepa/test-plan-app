import { deskFakes } from '../qa-agent.testing';
import { executeTool, toModelTool } from '../../agent-kit/tool-definition';
import type {
  QaScenarioSearch,
  QaAzureReader,
  QaAzureWriter,
  QaPlanReader,
  QaToolContext,
  QaScenarioWorkbench,
} from '../qa-agent.models';
import { findHuTestPlans, getTestPlan, getWorkItem, searchTestPlans, searchWorkItems } from './azure.tools';
import { getPlan, searchPlans, searchScenarios } from './plan.tools';
import { codeSources } from './code.tools';

function context(): {
  ctx: QaToolContext;
  azure: jasmine.SpyObj<QaAzureReader>;
  plans: jasmine.SpyObj<QaPlanReader>;
  scenarios: jasmine.SpyObj<QaScenarioWorkbench>;
} {
  const azure = jasmine.createSpyObj<QaAzureReader>('azure', [
    'searchWorkItems',
    'getWorkItem',
    'searchTestPlans',
    'getTestPlan',
    'huTestPlans',
  ]);
  const plans = jasmine.createSpyObj<QaPlanReader>('plans', ['searchPlans', 'getPlan', 'searchScenarios']);
  const azureWrite = jasmine.createSpyObj<QaAzureWriter>('azureWrite', ['createTestPlan']);
  const scenarios = jasmine.createSpyObj<QaScenarioWorkbench>('scenarios', [
    'generate',
    'draft',
    'editDraft',
    'saveToPlan',
    'planScenarios',
    'editPlanScenarios',
    'removeUserStory',
  ]);
  return { ctx: { azure, azureWrite, plans, scenarios, ...deskFakes() }, azure, plans, scenarios };
}

const PLAN_ID = '11111111-1111-4111-8111-111111111111';

describe('Agente de QA · herramientas de Azure (R)', () => {
  it('find_hu_test_plans muestra el plan (work item) que nombra la HU, su alcance y los demás de la épica', async () => {
    const { ctx, azure } = context();
    azure.huTestPlans.and.resolveTo({
      hu: { id: 7952558, title: 'MYC- Archivo de Error de validación de la carga masiva', type: 'User Story' },
      ancestors: [{ id: 7861798, type: 'Epic', title: 'HE03 - Mantenimiento comisiones' }],
      plans: [
        {
          id: 8118561,
          title: 'TEST PLAN EVC00057_ 8104789 SPRINT 259',
          type: 'Plan Evidencia Pruebas',
          state: 'New',
          iteration: 'VST\\2026',
          mentionsHu: true,
          reasons: ['la descripción menciona la HU por id', 'hijo de Epic 7861798'],
          scope: '#7952558 Validaciones del archivo de carga masiva',
        },
        {
          id: 7695070,
          title: 'TEST PLAN viejo',
          type: 'Plan Evidencia Pruebas',
          mentionsHu: false,
          reasons: ['hijo de Epic 7861798'],
        },
      ],
    });
    const result = await executeTool(findHuTestPlans, { hu_id: '7952558' }, ctx);
    expect(azure.huTestPlans).toHaveBeenCalledWith(7952558, undefined);
    const text = result.ok ? String(result.data) : '';
    expect(text).toContain('Padres: Epic 7861798');
    expect(text).toContain('## Planes que cubren la HU (1)');
    expect(text).toContain(
      '| 8118561 | TEST PLAN EVC00057_ 8104789 SPRINT 259 | Plan Evidencia Pruebas | New | 2026 |',
    );
    expect(text).toContain('Alcance de la HU en el plan 8118561: #7952558 Validaciones');
    expect(text).toContain('no mencionan la HU) (1)');
    expect(findHuTestPlans.kind).toBe('read');
  });

  it('find_hu_test_plans sin resultados lo dice claro', async () => {
    const { ctx, azure } = context();
    azure.huTestPlans.and.resolveTo({ hu: { id: 1, title: 'HU', type: 'User Story' }, ancestors: [], plans: [] });
    const result = await executeTool(findHuTestPlans, { hu_id: 1 }, ctx);
    expect(result.ok && String(result.data)).toContain('No se encontró ningún work item de plan de pruebas');
  });

  it('search_work_items mapea los filtros y devuelve una tabla', async () => {
    const { ctx, azure } = context();
    azure.searchWorkItems.and.resolveTo({
      items: [{ id: 1, title: 'Login', type: 'Bug', state: 'Active' }],
      total: 1,
    });
    const result = await executeTool(searchWorkItems, { text: 'Login', assigned_to: 'Ana' }, ctx);
    expect(azure.searchWorkItems).toHaveBeenCalledWith(
      jasmine.objectContaining({ text: 'Login', assignedTo: 'Ana', top: 15 }),
    );
    expect(result).toEqual({ ok: true, data: jasmine.stringContaining('| 1 | Bug | Active | Login |') });
  });

  it('get_work_item acepta el id como texto y rechaza ids no numéricos sin llamar al servicio', async () => {
    const { ctx, azure } = context();
    azure.getWorkItem.and.resolveTo({
      id: 7,
      title: 'HU',
      type: 'User Story',
      state: 'New',
      description: 'Desc',
      acceptanceCriteria: 'CA-01',
      relations: [{ rel: 'Link', url: 'https://x', name: 'Plan' }],
    });
    const ok = await executeTool(getWorkItem, { id: '7' }, ctx);
    expect(azure.getWorkItem).toHaveBeenCalledWith(7);
    expect(ok.ok && String(ok.data)).toContain('## Criterios de aceptación');
    const bad = await executeTool(getWorkItem, { id: 'https://evil' }, ctx);
    expect(bad.ok).toBeFalse();
    expect(azure.getWorkItem).toHaveBeenCalledTimes(1);
  });

  it('search_test_plans y get_test_plan pasan el proyecto y describen suites y casos', async () => {
    const { ctx, azure } = context();
    azure.searchTestPlans.and.resolveTo([]);
    const empty = await executeTool(searchTestPlans, { name: '8104789', project: 'Canales' }, ctx);
    expect(azure.searchTestPlans).toHaveBeenCalledWith({ name: '8104789', top: 15, project: 'Canales' });
    expect(empty).toEqual({ ok: true, data: 'No hay Test Plans que coincidan.' });

    azure.getTestPlan.and.resolveTo({
      id: 5,
      name: 'Plan 8104789',
      suites: [{ id: 6, name: 'Regresión', testCases: [{ id: 9, title: 'CP1 Carga' }] }],
    });
    const plan = await executeTool(getTestPlan, { id: 5 }, ctx);
    expect(azure.getTestPlan).toHaveBeenCalledWith(5, { includeCases: true, project: undefined });
    expect(plan.ok && String(plan.data)).toContain('- 9: CP1 Carga');
  });

  it('rechaza un proyecto con caracteres no permitidos', async () => {
    const { ctx, azure } = context();
    const result = await executeTool(searchTestPlans, { project: '../_apis' }, ctx);
    expect(result.ok).toBeFalse();
    expect(azure.searchTestPlans).not.toHaveBeenCalled();
  });

  it('el JSON Schema que ve el modelo sale del esquema zod', () => {
    const schema = toModelTool(getWorkItem as unknown as Parameters<typeof toModelTool>[0]).function.parameters as {
      required?: string[];
    };
    expect(schema.required).toEqual(['id']);
  });
});

describe('Agente de QA · herramientas de planes (R)', () => {
  it('search_plans lista los planes con sus HU', async () => {
    const { ctx, plans } = context();
    const plan = {
      id: 'p1',
      title: 'Plan A',
      createdAt: '2026-12-01T15:00:00Z',
      userStories: [{ id: 'u', customId: '81', title: 'HU', testCases: 2 }],
    };
    plans.searchPlans.and.resolveTo({ plans: [plan], total: 1 });
    const result = await executeTool(searchPlans, {}, ctx);
    expect(plans.searchPlans).toHaveBeenCalledWith('');
    expect(result.ok && String(result.data)).toContain('| p1 | Plan A | 2026-12-01 | 2 | 81 HU (2 CP) |');
    expect(result.ok && String(result.data)).toContain('1 plan(es) en total, con 2 escenarios.');

    // Con más planes de los que caben, el modelo tiene que saberlo para no dar una lista incompleta por buena.
    plans.searchPlans.and.resolveTo({ plans: [plan], total: 26 });
    const partial = await executeTool(searchPlans, {}, ctx);
    expect(partial.ok && String(partial.data)).toContain('Hay 26 planes; aquí van los 1 más recientes');
  });

  it('search_scenarios dice si coinciden todas las palabras, solo parte o ninguna', async () => {
    const { ctx, plans } = context();
    const match = { planId: 'p1', planTitle: 'Plan A', huId: '81', huTitle: 'Carga', n: 2, title: 'Duplicados' };
    const ask = async (found: Partial<QaScenarioSearch>) => {
      plans.searchScenarios.and.resolveTo({ matches: [match], total: 1, searched: 90, exact: true, ...found });
      const result = await executeTool(searchScenarios, { text: 'factura duplicada' }, ctx);
      return String(result.ok && result.data);
    };
    expect(await ask({})).toContain('| 81 Carga | CP2 | Duplicados | Plan A | p1 |');
    expect(await ask({ total: 60 })).toContain('60 de 90 escenarios mencionan «factura duplicada» (aquí 1)');
    expect(await ask({ exact: false })).toContain('Ningún escenario tiene todas las palabras');
    expect(await ask({ matches: [], total: 0 })).toContain('Ninguno de los 90 escenarios');
  });

  it('get_plan muestra los CP numerados y filtra por HU', async () => {
    const { ctx, plans } = context();
    plans.getPlan.and.resolveTo({
      id: 'p1',
      title: 'Plan A',
      userStories: [
        {
          id: 'u1',
          customId: '81',
          title: 'Carga',
          sprint: 'S1',
          acceptanceCriteria: 'CA-01',
          testCases: [
            { title: 'Carga ok', preconditions: '', expectedResults: 'Mensaje', steps: ['Abrir'] },
            {
              title: 'Carga inválida',
              preconditions: 'Archivo malo',
              expectedResults: 'Error',
              steps: ['Abrir', 'Cargar'],
            },
          ],
        },
        { id: 'u2', customId: '82', title: 'Otra', sprint: '', acceptanceCriteria: '', testCases: [] },
      ],
    });
    const result = await executeTool(getPlan, { id: PLAN_ID, hu: '81' }, ctx);
    const text = result.ok ? String(result.data) : '';
    expect(text).toContain('### CP2: Carga inválida');
    expect(text).toContain('2. Cargar');
    expect(text).not.toContain('HU 82');
  });

  it('get_plan devuelve error claro si el plan no existe', async () => {
    const { ctx, plans } = context();
    plans.getPlan.and.resolveTo(null);
    expect(await executeTool(getPlan, { id: PLAN_ID }, ctx)).toEqual({
      ok: false,
      error: `No existe el plan ${PLAN_ID} o no tienes acceso.`,
    });
  });

  it('get_plan con un número de Azure no consulta la base y dice cómo buscarlo', async () => {
    const { ctx, plans } = context();
    const result = await executeTool(getPlan, { id: '7695070' }, ctx);
    expect(!result.ok && result.error).toContain('search_plans');
    expect(plans.getPlan).not.toHaveBeenCalled();
  });
});

describe('Agente de QA · fuentes de las herramientas de código', () => {
  it('toma las rutas leídas y los diffs', () => {
    expect(codeSources('read_files', { repo: 'api', files: [{ path: 'a.ts' }, {}] })).toEqual(['api:a.ts']);
    expect(codeSources('diff_file', { path: 'b.ts' })).toEqual(['b.ts (diff)']);
    expect(codeSources('search_code', { query: 'x' })).toEqual([]);
  });
});
