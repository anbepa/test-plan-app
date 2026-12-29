import { deskFakes } from './qa-agent.testing';
import type { ChatMessage } from '../code-agent-runner';
import { hashArgs } from '../agent-kit/approval';
import type {
  QaAgentEvent,
  QaAppPlanDetail,
  QaAzureReader,
  QaAzureWriter,
  QaPlanReader,
  QaScenarioDraft,
  QaScenarioWorkbench,
  QaToolContext,
} from './qa-agent.models';
import { resumeQaAgentGraph, startQaAgentGraph, type QaRunOutcome } from './qa-agent-graph';
import { createQaToolRegistry } from './qa-agent-tools';
import { executeTool } from '../agent-kit/tool-definition';

type Reply = { message: ChatMessage };
let seq = 0;
const call = (name: string, args: unknown) => ({
  id: `s${++seq}`,
  type: 'function' as const,
  function: { name, arguments: JSON.stringify(args) },
});
const reply = (calls: ReturnType<typeof call>[]): Reply => ({
  message: { role: 'assistant', content: '', tool_calls: calls },
});
const answer = (text: string) => reply([call('answer', { answer: text })]);

const DRAFT: QaScenarioDraft = {
  id: 'B1',
  huId: '8104789',
  huTitle: 'Consultar saldo',
  sprint: 'Sprint 10',
  context: 'code',
  cases: [
    {
      title: 'Consulta exitosa',
      preconditions: 'Usuario activo',
      steps: [{ numero_paso: 1, accion: 'Ingresar' }],
      expectedResults: 'Ve el saldo',
    },
    {
      title: 'Usuario sin cuenta',
      preconditions: '',
      steps: [{ numero_paso: 1, accion: 'Ingresar' }],
      expectedResults: 'Mensaje',
    },
  ] as QaScenarioDraft['cases'],
  coverageGap: [],
};

function tools(): QaToolContext & { scenarios: jasmine.SpyObj<QaScenarioWorkbench> } {
  const scenarios = jasmine.createSpyObj<QaScenarioWorkbench>('scenarios', [
    'generate',
    'draft',
    'editDraft',
    'saveToPlan',
    'planScenarios',
    'editPlanScenarios',
    'removeUserStory',
  ]);
  scenarios.generate.and.callFake(async (_input, progress) => (progress('Revisando el código…'), DRAFT));
  scenarios.draft.and.callFake((id) => (id === 'B1' ? DRAFT : undefined));
  scenarios.planScenarios.and.resolveTo({ huTitle: 'Consultar saldo', cases: DRAFT.cases });
  scenarios.saveToPlan.and.resolveTo({
    planId: 'p-1',
    title: 'Plan HU 8104789',
    created: true,
    userStories: ['8104789'],
  });
  return {
    azure: jasmine.createSpyObj<QaAzureReader>('azure', [
      'searchWorkItems',
      'getWorkItem',
      'searchTestPlans',
      'getTestPlan',
    ]),
    azureWrite: jasmine.createSpyObj<QaAzureWriter>('azureWrite', ['createTestPlan']),
    plans: jasmine.createSpyObj<QaPlanReader>('plans', {
      searchPlans: undefined,
      getPlan: Promise.resolve({ id: 'p-1', title: 'Plan HU 8104789' } as QaAppPlanDetail),
      searchScenarios: undefined,
    }),
    scenarios,
    ...deskFakes(),
  };
}

function scripted(replies: Reply[]) {
  return async () => {
    const next = replies.shift();
    if (!next) throw new Error('sin más respuestas guionadas');
    return next;
  };
}
const hooks = (events: QaAgentEvent[] = []) => ({
  emit: (e: QaAgentEvent) => events.push(e),
  isCancelled: () => false,
});
const conversation = { id: 'conv-s', messages: [], context: { facts: [], domains: ['plan'] } };
const pauseOf = (o: QaRunOutcome | null) => (o as Extract<QaRunOutcome, { kind: 'pause' }>).pause;

describe('Agente de QA · plan de pruebas desde una HU (Fase 4)', () => {
  it('genera los escenarios y pide aprobación mostrando la lista de escenarios; al aprobar guarda el plan', async () => {
    const ctx = tools();
    const llm = scripted([
      reply([call('generate_scenarios', { hu_id: 8104789, context: 'code' })]),
      reply([call('save_test_plan', { draft_ids: ['B1'] })]),
      answer('Plan creado con 2 escenarios.'),
    ]);
    const events: QaAgentEvent[] = [];
    const outcome = await startQaAgentGraph(
      { llm, openCode: null, tools: ctx },
      'Crea el plan de pruebas de la HU 8104789',
      conversation,
      hooks(events),
    );

    expect(outcome?.kind).toBe('pause');
    const pause = pauseOf(outcome);
    expect(ctx.scenarios.generate).toHaveBeenCalledWith(
      jasmine.objectContaining({ huId: 8104789, context: 'code' }),
      jasmine.any(Function),
    );
    expect(events.some((e) => e.type === 'tool' && e.message === 'Revisando el código…')).toBeTrue();
    expect(ctx.scenarios.saveToPlan).not.toHaveBeenCalled();
    const [action] = pause.actions;
    expect(action.title).toBe('Crear plan de pruebas');
    const preview = action.details.find((d) => d.label.startsWith('HU 8104789'));
    expect(preview?.value).toContain('CP1. Consulta exitosa');
    expect(preview?.value).toContain('CP2. Usuario sin cuenta');

    const result = await resumeQaAgentGraph(
      pause.threadId,
      [{ id: action.id, approved: true, argsHash: hashArgs(action.args) }],
      hooks(),
    );
    expect(ctx.scenarios.saveToPlan).toHaveBeenCalledWith({ draftIds: ['B1'], planId: undefined, title: undefined });
    expect(result?.kind).toBe('answer');
  });

  it('aunque generar tarde varios minutos, llega a la tarjeta de aprobación', async () => {
    const ctx = tools();
    const realNow = Date.now.bind(Date);
    let extra = 0;
    spyOn(Date, 'now').and.callFake(() => realNow() + extra);
    ctx.scenarios.generate.and.callFake(async () => {
      extra += 6 * 60_000;
      return DRAFT;
    });
    const llm = jasmine
      .createSpy('llm')
      .and.callFake(
        scripted([
          reply([call('generate_scenarios', { hu_id: 8104789, context: 'code' })]),
          reply([call('save_test_plan', { draft_ids: ['B1'] })]),
        ]),
      );
    const outcome = await startQaAgentGraph(
      { llm, openCode: null, tools: ctx },
      'Crea el plan de pruebas de la HU 8104789',
      conversation,
      hooks(),
    );
    expect(llm.calls.mostRecent().args[1].forceTool).toBeUndefined();
    expect(outcome?.kind).toBe('pause');
    expect(pauseOf(outcome).actions[0].title).toBe('Crear plan de pruebas');
  });

  it('rechazar la tarjeta no guarda el plan', async () => {
    const ctx = tools();
    const llm = scripted([reply([call('save_test_plan', { draft_ids: ['B1'] })]), answer('No se guardó.')]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: ctx }, 'Guarda el plan', conversation, hooks()),
    );
    const [action] = pause.actions;
    await resumeQaAgentGraph(
      pause.threadId,
      [{ id: action.id, approved: false, argsHash: hashArgs(action.args) }],
      hooks(),
    );
    expect(ctx.scenarios.saveToPlan).not.toHaveBeenCalled();
  });

  it('editar escenarios guardados muestra los cambios (simulación) antes de aprobar', async () => {
    const ctx = tools();
    ctx.scenarios.editPlanScenarios.and.resolveTo({
      cases: [],
      changes: [{ kind: 'update', target: 'CP1', detail: 'título', before: 'Viejo', after: 'Nuevo' }],
      errors: [],
    });
    const ops = [{ op: 'update_case', case: 1, title: 'Nuevo' }];
    const llm = scripted([reply([call('edit_plan_scenarios', { plan_id: 'p-1', hu_id: '8104789', ops })])]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: ctx }, 'Cambia el CP1 del plan', conversation, hooks()),
    );
    expect(ctx.scenarios.editPlanScenarios).toHaveBeenCalledWith('p-1', '8104789', jasmine.any(Array), true);
    expect(pause.actions[0].details.find((d) => d.label === 'Cambios')?.value).toBe('~ CP1: título «Viejo» → «Nuevo»');
    expect(pause.actions[0].details.find((d) => d.label === 'Plan')?.value).toBe('Plan HU 8104789');
    expect(pause.actions[0].kind).toBe('write');
  });

  it('editar borrando un escenario pide la segunda confirmación', async () => {
    const ctx = tools();
    ctx.scenarios.editPlanScenarios.and.resolveTo({ cases: [], changes: [], errors: [] });
    const args = { plan_id: 'p-1', hu_id: '8104789', ops: [{ op: 'delete_case', case: 2 }] };
    const llm = scripted([reply([call('edit_plan_scenarios', args)])]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: ctx }, 'Borra el CP2 del plan', conversation, hooks()),
    );
    expect(pause.actions[0].kind).toBe('danger');
  });

  it('una acción que no se puede hacer no llega a la tarjeta: el modelo recibe el motivo', async () => {
    const ctx = tools();
    (ctx.plans.getPlan as jasmine.Spy).and.resolveTo(null);
    const seen: ChatMessage[][] = [];
    const replies = [
      reply([call('remove_user_story_from_plan', { plan_id: 'no-existe', hu_id: '8104789' })]),
      answer('Ese plan no existe.'),
    ];
    const outcome = await startQaAgentGraph(
      {
        llm: async (messages) => {
          seen.push(messages);
          return replies.shift()!;
        },
        openCode: null,
        tools: ctx,
      },
      'Quita la HU del plan',
      conversation,
      hooks(),
    );
    expect(outcome?.kind).toBe('answer');
    expect(String(seen[1].at(-1)?.content)).toContain('No existe el plan no-existe en la app');
    expect(ctx.scenarios.removeUserStory).not.toHaveBeenCalled();
  });

  it('quitar una HU es peligrosa: sin segunda confirmación queda bloqueada', async () => {
    const ctx = tools();
    const llm = scripted([
      reply([call('remove_user_story_from_plan', { plan_id: 'p-1', hu_id: '8104789' })]),
      answer('Bloqueada.'),
    ]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: ctx }, 'Quita la HU del plan', conversation, hooks()),
    );
    const [action] = pause.actions;
    expect(action.kind).toBe('danger');
    // Quien aprueba ve el nombre del plan y lo que se pierde, no ids.
    expect(action.details.map((d) => d.label)).toEqual([
      'HU',
      'Plan',
      'HU',
      'Se borran 2 escenarios (no se puede deshacer)',
    ]);
    const result = await resumeQaAgentGraph(
      pause.threadId,
      [{ id: action.id, approved: true, argsHash: hashArgs(action.args) }],
      hooks(),
    );
    expect(ctx.scenarios.removeUserStory).not.toHaveBeenCalled();
    expect(result?.kind === 'answer' && result.answer.actions?.[0].status).toBe('blocked');
  });
});

describe('Herramientas de escenarios', () => {
  const registry = createQaToolRegistry();

  it('edit_draft_scenarios devuelve el error de la operación sin guardar', async () => {
    const ctx = tools();
    ctx.scenarios.editDraft.and.returnValue({ cases: [], changes: [], errors: ['No existe el escenario 9.'] });
    const result = await executeTool(
      registry.get('edit_draft_scenarios')!,
      { draft_id: 'B1', ops: [{ op: 'delete_case', case: 9 }] },
      ctx,
    );
    expect(result).toEqual({ ok: false, error: 'No existe el escenario 9.' });
  });

  it('read_plan_scenarios describe la matriz guardada', async () => {
    const ctx = tools();
    ctx.scenarios.planScenarios.and.resolveTo({ huTitle: 'Consultar saldo', cases: DRAFT.cases });
    const result = await executeTool(registry.get('read_plan_scenarios')!, { plan_id: 'p-1', hu_id: '8104789' }, ctx);
    expect(result.ok && (result.data as string)).toContain('CP2 · Usuario sin cuenta');
  });

  it('generate_scenarios rechaza un id de HU inválido sin llamar al generador', async () => {
    const ctx = tools();
    const result = await executeTool(registry.get('generate_scenarios')!, { hu_id: 'abc', context: 'code' }, ctx);
    expect(result.ok).toBeFalse();
    expect(ctx.scenarios.generate).not.toHaveBeenCalled();
  });
});
