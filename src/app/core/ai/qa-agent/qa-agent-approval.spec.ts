import { deskFakes } from './qa-agent.testing';
import type { ChatMessage } from '../code-agent-runner';
import { hashArgs, type ApprovalDecision } from '../agent-kit/approval';
import type {
  QaAgentEvent,
  QaAgentGateway,
  QaAzureReader,
  QaAzureWriter,
  QaPendingAction,
  QaPlanReader,
  QaScenarioWorkbench,
} from './qa-agent.models';
import {
  APPROVAL_EXPIRED,
  discardQaAgentThread,
  resumeQaAgentGraph,
  startQaAgentGraph,
  type QaRunOutcome,
} from './qa-agent-graph';

type Reply = { message: ChatMessage };

let seq = 0;
function call(name: string, args: unknown): NonNullable<ChatMessage['tool_calls']>[number] {
  return { id: `w${++seq}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}
const reply = (calls: ReturnType<typeof call>[]): Reply => ({
  message: { role: 'assistant', content: '', tool_calls: calls },
});
const answer = (text: string) => reply([call('answer', { answer: text })]);

function fakes() {
  const azure = jasmine.createSpyObj<QaAzureReader>('azure', [
    'searchWorkItems',
    'getWorkItem',
    'searchTestPlans',
    'getTestPlan',
  ]);
  const azureWrite = jasmine.createSpyObj<QaAzureWriter>('azureWrite', [
    'createTestPlan',
    'createTestSuite',
    'addWorkItemLink',
    'updateWorkItemFields',
    'uploadRiskMatrix',
    'attachFile',
  ]);
  azureWrite.createTestPlan.and.callFake(async (input) => ({ id: 501, name: input.name, rootSuiteId: 502 }));
  azureWrite.addWorkItemLink.and.callFake(async (input) => ({ workItemId: input.workItemId }));
  const plans = jasmine.createSpyObj<QaPlanReader>('plans', ['searchPlans', 'getPlan', 'searchScenarios']);
  const scenarios = jasmine.createSpyObj<QaScenarioWorkbench>('scenarios', [
    'generate',
    'draft',
    'editDraft',
    'saveToPlan',
    'planScenarios',
    'editPlanScenarios',
    'removeUserStory',
  ]);
  return { azure, azureWrite, plans, scenarios, ...deskFakes() };
}

/** LLM guionado que registra lo que recibió en cada llamada. */
function scripted(replies: Reply[]) {
  const seen: ChatMessage[][] = [];
  const llm = async (messages: ChatMessage[]) => {
    seen.push(messages);
    const next = replies.shift();
    if (!next) throw new Error('sin más respuestas guionadas');
    return next;
  };
  return { llm, seen };
}

const hooks = (events: QaAgentEvent[] = [], isCancelled = () => false) => ({
  emit: (e: QaAgentEvent) => events.push(e),
  isCancelled,
});
const conversation = { id: 'conv-1', messages: [], context: { facts: [], domains: ['azure'] } };

function approve(action: QaPendingAction, extra: Partial<ApprovalDecision> = {}): ApprovalDecision {
  return { id: action.id, approved: true, argsHash: hashArgs(action.args), ...extra };
}

function pauseOf(outcome: QaRunOutcome | null) {
  expect(outcome?.kind).toBe('pause');
  return (outcome as Extract<QaRunOutcome, { kind: 'pause' }>).pause;
}

function answerOf(outcome: QaRunOutcome | null) {
  expect(outcome?.kind).toBe('answer');
  return (outcome as Extract<QaRunOutcome, { kind: 'answer' }>).answer;
}

const PLAN_AND_LINK = () =>
  reply([
    call('create_test_plan', { name: 'Plan HU 8104789' }),
    call('add_link_to_work_item', { work_item_id: 8104789, url: 'https://test-plan-app.vercel.app/plan/1' }),
  ]);

describe('Agente de QA · aprobaciones (Fase 3)', () => {
  it('se detiene antes de escribir y muestra UNA tarjeta con las 2 acciones; nada se ejecuta aún', async () => {
    const f = fakes();
    const { llm } = scripted([PLAN_AND_LINK()]);
    const gateway: QaAgentGateway = { llm, openCode: null, tools: f };

    const pause = pauseOf(
      await startQaAgentGraph(
        gateway,
        'Crea un Test Plan en Azure para la HU 8104789 y asocia el link',
        conversation,
        hooks(),
      ),
    );

    expect(pause.actions.map((a) => a.tool)).toEqual(['create_test_plan', 'add_link_to_work_item']);
    expect(pause.actions[0].title).toContain('Plan HU 8104789');
    expect(pause.actions[0].details).toContain(
      jasmine.objectContaining({ key: 'name', label: 'Nombre', value: 'Plan HU 8104789', editable: true }),
    );
    expect(f.azureWrite.createTestPlan).not.toHaveBeenCalled();
    expect(f.azureWrite.addWorkItemLink).not.toHaveBeenCalled();
    await discardQaAgentThread(pause.threadId);
    await expectAsync(resumeQaAgentGraph(pause.threadId, [], hooks())).toBeRejectedWithError(APPROVAL_EXPIRED);
  });

  it('aprobar todo ejecuta en orden y el modelo recibe el resultado', async () => {
    const f = fakes();
    const order: string[] = [];
    f.azureWrite.createTestPlan.and.callFake(async (i) => (order.push('plan'), { id: 501, name: i.name }));
    f.azureWrite.addWorkItemLink.and.callFake(async (i) => (order.push('link'), { workItemId: i.workItemId }));
    const { llm, seen } = scripted([PLAN_AND_LINK(), answer('Listo: plan 501 creado y link agregado.')]);
    const events: QaAgentEvent[] = [];
    const pause = pauseOf(
      await startQaAgentGraph(
        { llm, openCode: null, tools: f },
        'Crea el plan en Azure y el link',
        conversation,
        hooks(),
      ),
    );

    const result = answerOf(
      await resumeQaAgentGraph(
        pause.threadId,
        pause.actions.map((a) => approve(a)),
        hooks(events),
      ),
    );

    expect(order).toEqual(['plan', 'link']);
    expect(f.azureWrite.createTestPlan).toHaveBeenCalledWith(jasmine.objectContaining({ name: 'Plan HU 8104789' }));
    expect(result.answer).toContain('plan 501');
    expect(result.actions!.map((a) => a.status)).toEqual(['executed', 'executed']);
    expect(events.filter((e) => e.type === 'action').length).toBe(2);
    const toolResults = seen[1].filter((m) => m.role === 'tool').map((m) => m.content);
    expect(toolResults[0]).toContain('Test Plan creado: 501');
    await expectAsync(resumeQaAgentGraph(pause.threadId, [], hooks())).toBeRejectedWithError(APPROVAL_EXPIRED);
  });

  it('rechazar no escribe nada y el modelo recibe "rechazada por el usuario"', async () => {
    const f = fakes();
    const { llm, seen } = scripted([PLAN_AND_LINK(), answer('No hice cambios.')]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );

    const result = answerOf(
      await resumeQaAgentGraph(
        pause.threadId,
        pause.actions.map((a) => ({ id: a.id, approved: false, argsHash: a.argsHash })),
        hooks(),
      ),
    );

    expect(f.azureWrite.createTestPlan).not.toHaveBeenCalled();
    expect(f.azureWrite.addWorkItemLink).not.toHaveBeenCalled();
    expect(result.actions!.map((a) => a.status)).toEqual(['rejected', 'rejected']);
    expect(seen[1].filter((m) => m.role === 'tool').map((m) => m.content)).toEqual([
      'Rechazada por el usuario. No se ejecutó.',
      'Rechazada por el usuario. No se ejecutó.',
    ]);
  });

  it('aprobar una y rechazar la otra ejecuta solo la aprobada', async () => {
    const f = fakes();
    const { llm } = scripted([PLAN_AND_LINK(), answer('Creé el plan; el link no.')]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );
    const [plan, link] = pause.actions;

    await resumeQaAgentGraph(
      pause.threadId,
      [approve(plan), { id: link.id, approved: false, argsHash: link.argsHash }],
      hooks(),
    );

    expect(f.azureWrite.createTestPlan).toHaveBeenCalledTimes(1);
    expect(f.azureWrite.addWorkItemLink).not.toHaveBeenCalled();
  });

  it('argumentos editados en la tarjeta: se ejecuta con los editados (y se validan con zod)', async () => {
    const f = fakes();
    const { llm } = scripted([PLAN_AND_LINK(), answer('Hecho.')]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );
    const [plan, link] = pause.actions;
    const edited = { ...(plan.args as object), name: 'Plan corregido' };

    await resumeQaAgentGraph(
      pause.threadId,
      [{ id: plan.id, approved: true, argsHash: hashArgs(edited), editedArgs: edited }, approve(link)],
      hooks(),
    );

    expect(f.azureWrite.createTestPlan).toHaveBeenCalledWith(jasmine.objectContaining({ name: 'Plan corregido' }));
  });

  it('si los argumentos no coinciden con los aprobados (hash), no se ejecuta', async () => {
    const f = fakes();
    const { llm, seen } = scripted([PLAN_AND_LINK(), answer('No se pudo.')]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );
    const [plan, link] = pause.actions;
    const tampered = { ...(plan.args as object), name: 'Otro nombre' };

    const result = answerOf(
      await resumeQaAgentGraph(
        pause.threadId,
        [{ id: plan.id, approved: true, argsHash: plan.argsHash, editedArgs: tampered }, approve(link)],
        hooks(),
      ),
    );

    expect(f.azureWrite.createTestPlan).not.toHaveBeenCalled();
    expect(f.azureWrite.addWorkItemLink).toHaveBeenCalledTimes(1);
    expect(result.actions![0].status).toBe('blocked');
    expect(seen[1].find((m) => m.role === 'tool')?.content).toContain('no coinciden');
  });

  it('una aprobación sin decisión para esa llamada no ejecuta nada', async () => {
    const f = fakes();
    const { llm } = scripted([PLAN_AND_LINK(), answer('Nada.')]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );

    const result = answerOf(await resumeQaAgentGraph(pause.threadId, [], hooks()));

    expect(f.azureWrite.createTestPlan).not.toHaveBeenCalled();
    expect(result.actions!.every((a) => a.status === 'blocked')).toBeTrue();
  });

  it('argumentos inválidos (zod) no llegan a la tarjeta: el modelo recibe el error', async () => {
    const f = fakes();
    const { llm, seen } = scripted([
      reply([call('add_link_to_work_item', { work_item_id: 8104789, url: 'http://inseguro.com' })]),
      answer('El enlace debe ser https.'),
    ]);

    const outcome = await startQaAgentGraph(
      { llm, openCode: null, tools: f },
      'Agrega el link en Azure',
      conversation,
      hooks(),
    );

    // Sin acciones válidas no hay pausa: la llamada se bloquea y el modelo responde.
    expect(answerOf(outcome).answer).toContain('https');
    expect(f.azureWrite.addWorkItemLink).not.toHaveBeenCalled();
    expect(seen[1].find((m) => m.role === 'tool')?.content).toContain('falta la aprobación');
  });

  it('una pausa descartada (cancelar o nueva conversación) vence y no se puede reanudar', async () => {
    const f = fakes();
    const { llm } = scripted([PLAN_AND_LINK()]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );

    await discardQaAgentThread(pause.threadId);

    await expectAsync(
      resumeQaAgentGraph(
        pause.threadId,
        pause.actions.map((a) => approve(a)),
        hooks(),
      ),
    ).toBeRejectedWithError(APPROVAL_EXPIRED);
    expect(f.azureWrite.createTestPlan).not.toHaveBeenCalled();
  });

  it('un fallo de Azure al ejecutar queda como "failed" y el modelo lo sabe', async () => {
    const f = fakes();
    f.azureWrite.createTestPlan.and.rejectWith(new Error('Azure DevOps rechazó el pedido: nombre duplicado'));
    const { llm, seen } = scripted([
      reply([call('create_test_plan', { name: 'Plan HU 8104789' })]),
      answer('No se pudo crear: nombre duplicado.'),
    ]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );

    const result = answerOf(
      await resumeQaAgentGraph(
        pause.threadId,
        pause.actions.map((a) => approve(a)),
        hooks(),
      ),
    );

    expect(result.actions![0].status).toBe('failed');
    expect(seen[1].find((m) => m.role === 'tool')?.content).toContain('nombre duplicado');
  });

  it('las lecturas del mismo paso no piden aprobación y se ejecutan junto con las aprobadas', async () => {
    const f = fakes();
    f.azure.getWorkItem.and.resolveTo({
      id: 8104789,
      title: 'Carga',
      type: 'User Story',
      state: 'Active',
      description: '',
      acceptanceCriteria: '',
      relations: [],
    });
    const { llm } = scripted([
      reply([
        call('get_work_item', { id: 8104789 }),
        call('update_work_item_fields', { work_item_id: 8104789, comment: 'Plan listo' }),
      ]),
      answer('Comentario agregado.'),
    ]);
    const pause = pauseOf(
      await startQaAgentGraph(
        { llm, openCode: null, tools: f },
        'Comenta en el work item de Azure',
        conversation,
        hooks(),
      ),
    );
    expect(pause.actions.map((a) => a.tool)).toEqual(['update_work_item_fields']);
    // Solo la lee la tarjeta, para mostrar el nombre del work item.
    expect(f.azure.getWorkItem).toHaveBeenCalledTimes(1);
    expect(pause.actions[0].details.find((d) => d.label === 'En Azure')?.value).toContain('«Carga»');

    f.azureWrite.updateWorkItemFields.and.resolveTo({ workItemId: 8104789, updated: ['System.History'] });
    await resumeQaAgentGraph(
      pause.threadId,
      pause.actions.map((a) => approve(a)),
      hooks(),
    );

    expect(f.azure.getWorkItem).toHaveBeenCalledTimes(2);
    expect(f.azureWrite.updateWorkItemFields).toHaveBeenCalledWith({
      workItemId: 8104789,
      fields: { 'System.History': 'Plan listo' },
    });
  });

  it('cancelar durante la reanudación devuelve null', async () => {
    const f = fakes();
    let cancelled = false;
    f.azureWrite.createTestPlan.and.callFake(async (i) => {
      cancelled = true;
      return { id: 1, name: i.name };
    });
    const { llm } = scripted([reply([call('create_test_plan', { name: 'Plan' })]), answer('x')]);
    const pause = pauseOf(
      await startQaAgentGraph({ llm, openCode: null, tools: f }, 'Crea el plan en Azure', conversation, hooks()),
    );

    const outcome = await resumeQaAgentGraph(
      pause.threadId,
      pause.actions.map((a) => approve(a)),
      hooks([], () => cancelled),
    );

    expect(outcome).toBeNull();
  });
});
