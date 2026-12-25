import { AiQuotaError } from '../ai-quota';
import { deskFakes } from './qa-agent.testing';
import type { ChatMessage } from '../code-agent-runner';
import type {
  QaAgentEvent,
  QaAgentGateway,
  QaAzureReader,
  QaAzureWriter,
  QaPlanReader,
  QaScenarioWorkbench,
} from './qa-agent.models';
import { startQaAgentGraph } from './qa-agent-graph';
import { QA_AGENT_BUDGET } from '../../config/qa-agent-prompts.config';

type LlmOptions = { tools: unknown[]; forceTool?: string; thinking?: boolean };
type Reply = { message: ChatMessage; truncated?: boolean };

let seq = 0;
function call(name: string, args: unknown): NonNullable<ChatMessage['tool_calls']>[number] {
  return { id: `q${++seq}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}
const reply = (calls: ReturnType<typeof call>[], content = ''): Reply => ({
  message: { role: 'assistant', content, tool_calls: calls },
});

function fakeReaders() {
  const azure = jasmine.createSpyObj<QaAzureReader>('azure', [
    'searchWorkItems',
    'getWorkItem',
    'searchTestPlans',
    'getTestPlan',
  ]);
  const plans = jasmine.createSpyObj<QaPlanReader>('plans', ['searchPlans', 'getPlan', 'searchScenarios']);
  plans.searchPlans.and.resolveTo({
    plans: [
      {
        id: 'p-1',
        title: 'Plan HU 8104789',
        userStories: [{ id: 'u1', customId: '8104789', title: 'Carga', testCases: 3 }],
      },
    ],
    total: 1,
  });
  const azureWrite = jasmine.createSpyObj<QaAzureWriter>('azureWrite', [
    'createTestPlan',
    'createTestSuite',
    'addWorkItemLink',
    'updateWorkItemFields',
    'uploadRiskMatrix',
    'attachFile',
  ]);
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

/** LLM guionado: devuelve las respuestas en orden y registra lo que recibió. */
function scripted(replies: Reply[]) {
  const seen: { messages: ChatMessage[]; options: LlmOptions }[] = [];
  const llm = async (messages: ChatMessage[], options: LlmOptions) => {
    seen.push({ messages, options });
    const next = replies.shift();
    if (!next) throw new Error('sin más respuestas guionadas');
    return next;
  };
  return { llm, seen };
}

function toolNames(options: LlmOptions): string[] {
  return (options.tools as { function: { name: string } }[]).map((t) => t.function.name);
}

async function run(gateway: QaAgentGateway, question: string, isCancelled = () => false) {
  const events: QaAgentEvent[] = [];
  const outcome = await startQaAgentGraph(
    gateway,
    question,
    { messages: [], context: { facts: [], domains: [] } },
    { emit: (e) => events.push(e), isCancelled },
  );
  return { result: outcome?.kind === 'answer' ? outcome.answer : null, events };
}

describe('Agente de QA · grafo (solo lectura)', () => {
  it('route elige "plan" por palabras clave (sin llamar al modelo) y solo pasa esas herramientas', async () => {
    const readers = fakeReaders();
    const { llm, seen } = scripted([
      reply([call('search_plans', { text: '8104789' })]),
      reply([call('answer', { answer: 'Tienes el plan **Plan HU 8104789**.', sources: ['p-1'] })]),
    ]);
    const { result, events } = await run(
      { llm, openCode: null, tools: readers },
      '¿Qué planes tengo de la HU 8104789?',
    );

    expect(readers.plans.searchPlans).toHaveBeenCalledWith('8104789');
    expect(result?.answer).toContain('Plan HU 8104789');
    expect(result?.context.domains).toEqual(['plan']);
    expect(result?.context.workItemId).toBe(8104789);
    expect(events).toContain(jasmine.objectContaining({ type: 'domains', domains: ['plan'] }));
    const names = toolNames(seen[0].options);
    expect(names).toContain('search_plans');
    expect(names).not.toContain('search_work_items');
    expect(names).toContain('answer');
    // El resultado de la herramienta viaja al modelo como dato.
    expect(seen[1].messages.some((m) => m.role === 'tool' && String(m.content).includes('p-1'))).toBeTrue();
  });

  it('sin pistas, route hace una llamada corta con select_domains', async () => {
    const readers = fakeReaders();
    const { llm, seen } = scripted([
      reply([call('select_domains', { domains: ['azure'] })]),
      reply([call('answer', { answer: 'Listo.' })]),
    ]);
    const { result } = await run({ llm, openCode: null, tools: readers }, 'Hola, ¿qué puedes hacer?');
    expect(seen[0].options.forceTool).toBe('select_domains');
    expect(result?.context.domains).toEqual(['azure']);
    expect(toolNames(seen[1].options)).toContain('get_work_item');
  });

  it('con el cupo de IA agotado, se detiene en la primera llamada en vez de seguir intentando', async () => {
    const llm = jasmine.createSpy('llm').and.rejectWith(new AiQuotaError());
    const asking = run({ llm, openCode: null, tools: fakeReaders() }, 'Hola, ¿qué puedes hacer?');
    await expectAsync(asking).toBeRejectedWithError(AiQuotaError);
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it('si Copilot agota el tiempo al elegir herramientas, tampoco sigue preguntando', async () => {
    const llm = jasmine.createSpy('llm').and.rejectWith({ status: 504 });
    const isFinalError = (error: unknown) => (error as { status?: number }).status === 504;
    const asking = run({ llm, openCode: null, tools: fakeReaders(), isFinalError }, 'Hola, ¿qué puedes hacer?');
    await expectAsync(asking).toBeRejected();
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it('una herramienta de otro dominio no se ejecuta hasta llamar a switch_domains', async () => {
    const readers = fakeReaders();
    readers.azure.getWorkItem.and.resolveTo({
      id: 8104789,
      title: 'Carga masiva',
      type: 'User Story',
      state: 'Active',
      description: 'desc',
      acceptanceCriteria: 'CA-01',
      relations: [],
    });
    const { llm, seen } = scripted([
      reply([call('get_work_item', { id: 8104789 })]),
      reply([call('switch_domains', { domains: ['plan', 'azure'] })]),
      reply([call('get_work_item', { id: '8104789' })]),
      reply([call('answer', { answer: 'La HU está activa.' })]),
    ]);
    const { result } = await run({ llm, openCode: null, tools: readers }, '¿Qué escenarios tiene el plan?');
    expect(readers.azure.getWorkItem).toHaveBeenCalledTimes(1);
    expect(readers.azure.getWorkItem).toHaveBeenCalledWith(8104789);
    const firstTool = seen[1].messages.find((m) => m.role === 'tool');
    expect(String(firstTool?.content)).toContain('no disponible');
    expect(result?.context.domains).toEqual(['plan', 'azure']);
    expect(result?.stats.toolCalls).toBe(1);
  });

  it('switch_domains agrega dominios sin quitar los activos', async () => {
    const { llm } = scripted([
      reply([call('switch_domains', { domains: ['azure'] })]),
      reply([call('answer', { answer: 'Ok.' })]),
    ]);
    const { result } = await run(
      { llm, openCode: null, tools: fakeReaders() },
      'crea la rama feature/x en el primer repositorio SAF',
    );
    expect(result?.context.domains?.[0]).toBe('azure');
    expect(result?.context.domains).toContain('pipelines');
  });

  it('cada paso reenvía idéntico lo anterior: así el proveedor lo cobra como repetido', async () => {
    const readers = fakeReaders();
    readers.plans.searchPlans.and.rejectWith(new Error('dato largo '.repeat(600)));
    const { llm, seen } = scripted([
      ...Array.from({ length: 5 }, () => reply([call('search_plans', {})])),
      // Pedir dominios que ya están activos no puede cambiar las instrucciones.
      reply([call('switch_domains', { domains: ['plan'] })]),
      reply([call('answer', { answer: 'Listo.' })]),
    ]);
    await run({ llm, openCode: null, tools: readers }, 'lista mis planes y busca la HU en azure');
    expect(seen.length).toBe(7);
    seen.slice(1).forEach((step, i) => {
      const before = seen[i].messages;
      expect(step.messages.slice(0, before.length)).toEqual(before);
      expect(step.options.tools).toEqual(seen[i].options.tools);
    });
  });

  it('los errores de la herramienta llegan al modelo como texto, sin romper el grafo', async () => {
    const readers = fakeReaders();
    readers.plans.searchPlans.and.rejectWith(new Error('sin red'));
    const { llm, seen } = scripted([
      reply([call('search_plans', {})]),
      reply([call('answer', { answer: 'No pude consultar los planes.' })]),
    ]);
    const { result } = await run({ llm, openCode: null, tools: readers }, 'lista mis planes');
    expect(String(seen[1].messages.find((m) => m.role === 'tool')?.content)).toContain('Error: sin red');
    expect(result?.answer).toContain('No pude');
  });

  it('remember guarda el hecho en el contexto y plan emite los pasos', async () => {
    const { llm } = scripted([
      reply([
        call('plan', { steps: ['Buscar el plan', 'Responder'] }),
        call('remember', { fact: 'El plan activo es p-1' }),
      ]),
      reply([call('answer', { answer: 'Ok.' })]),
    ]);
    const { result, events } = await run({ llm, openCode: null, tools: fakeReaders() }, 'usa el plan p-1');
    expect(result?.plan).toEqual(['Buscar el plan', 'Responder']);
    expect(result?.context.facts).toEqual(['El plan activo es p-1']);
    expect(events).toContain(jasmine.objectContaining({ type: 'note', note: 'El plan activo es p-1' }));
  });

  it('el código solo se abre si el dominio codigo está activo y hay una HU', async () => {
    const runTool = jasmine.createSpy('runTool').and.resolveTo('archivo leído');
    const openCode = jasmine.createSpy('openCode').and.resolveTo({ label: 'repo', runTool });
    const { llm } = scripted([
      reply([call('search_code', { query: 'Carga' })]),
      reply([call('answer', { answer: 'Encontrado.' })]),
    ]);
    const { result } = await run(
      { llm, openCode, tools: fakeReaders() },
      '¿Qué endpoint usa el código de la HU 8104789?',
    );
    expect(openCode).toHaveBeenCalledWith(8104789);
    expect(runTool).toHaveBeenCalledWith('search_code', { query: 'Carga' });
    expect(result?.answer).toBe('Encontrado.');
  });

  it('un repo nombrado en el pedido se abre por nombre, sin HU', async () => {
    const runTool = jasmine.createSpy('runTool').and.resolveTo('ForgivenessController.java');
    const openCode = jasmine.createSpy('openCode').and.resolveTo({ label: 'NU0139001_SAF_ms_maintenance', runTool });
    const { llm } = scripted([
      reply([call('search_code', { query: 'forgiveness' })]),
      reply([call('answer', { answer: 'Endpoints encontrados.' })]),
    ]);
    const { result } = await run(
      { llm, openCode, tools: fakeReaders() },
      'Prueba el repo NU0139001_SAF_ms_maintenance que está en GitHub: ¿qué endpoints expone?',
    );
    expect(openCode).toHaveBeenCalledOnceWith('NU0139001_SAF_ms_maintenance');
    expect(runTool).toHaveBeenCalledWith('search_code', { query: 'forgiveness' });
    expect(result?.context.codeRepo).toBe('NU0139001_SAF_ms_maintenance');
  });

  it('open_repo abre el repo elegido por el modelo y las lecturas siguientes lo usan', async () => {
    const runTool = jasmine.createSpy('runTool').and.resolveTo('contenido');
    const openCode = jasmine.createSpy('openCode').and.resolveTo({ label: 'NU0139001_SAF_ms_users', runTool });
    const { llm } = scripted([
      reply([call('open_repo', { repo: 'ms_users' })]),
      reply([call('read_files', { files: [{ path: '/README.md' }] })]),
      reply([call('answer', { answer: 'Listo.' })]),
    ]);
    const { result } = await run(
      { llm, openCode, tools: fakeReaders() },
      '¿qué hace el código del microservicio de usuarios?',
    );
    expect(openCode).toHaveBeenCalledOnceWith('ms_users');
    expect(runTool).toHaveBeenCalledWith('read_files', { files: [{ path: '/README.md' }] });
    expect(result?.answer).toBe('Listo.');
  });

  it('agota el presupuesto: fuerza answer en el último paso', async () => {
    const replies: Reply[] = Array.from({ length: QA_AGENT_BUDGET.maxSteps }, () => reply([call('search_plans', {})]));
    replies.push(reply([call('answer', { answer: 'Resumen con lo que hay.' })]));
    const { llm, seen } = scripted(replies);
    const { result } = await run({ llm, openCode: null, tools: fakeReaders() }, 'revisa todos mis planes');
    expect(seen[seen.length - 1].options.forceTool).toBe('answer');
    expect(result?.answer).toBe('Resumen con lo que hay.');
  });

  it('una respuesta cortada al comienzo se continúa; no se da por terminada', async () => {
    const { llm, seen } = scripted([
      { message: { role: 'assistant', content: 'Tienes tres pla' }, truncated: true },
      { message: { role: 'assistant', content: 'nes de prueba.' } },
    ]);
    const { result } = await run({ llm, openCode: null, tools: fakeReaders() }, 'mis planes');
    expect(seen.length).toBe(2);
    expect(result?.answer).toBe('Tienes tres planes de prueba.');
    const cut = scripted([{ message: { role: 'assistant', content: 'Tienes tres pla' }, truncated: true }]);
    const partial = await run({ llm: cut.llm, openCode: null, tools: fakeReaders() }, 'mis planes');
    expect(partial.result?.answer).toContain('quedó cortada');
  });

  it('argumentos cortados: no consulta todo por error, pide repetir la llamada', async () => {
    const tools = fakeReaders();
    const broken = { ...call('search_plans', {}), function: { name: 'search_plans', arguments: '{"text": "79' } };
    const { llm, seen } = scripted([reply([broken]), reply([call('answer', { answer: 'Listo.' })])]);
    await run({ llm, openCode: null, tools }, 'mis planes');
    expect(tools.plans.searchPlans).not.toHaveBeenCalled();
    expect(String(seen[1].messages.at(-1)?.content)).toContain('llegaron incompletos');
  });

  it('cancelado devuelve null', async () => {
    let cancelled = false;
    const llm = async () => {
      cancelled = true;
      return reply([call('answer', { answer: 'tarde' })]);
    };
    const { result } = await run({ llm, openCode: null, tools: fakeReaders() }, 'mis planes', () => cancelled);
    expect(result).toBeNull();
  });

  it('un texto largo sin herramientas se toma como respuesta', async () => {
    const long = 'Respuesta directa. '.repeat(40);
    const { llm } = scripted([{ message: { role: 'assistant', content: long } }]);
    const { result } = await run({ llm, openCode: null, tools: fakeReaders() }, 'mis planes');
    expect(result?.answer).toBe(long.trim());
  });
  it('un estado de release dicho de memoria (texto sin herramientas) se devuelve una vez para consultarlo', async () => {
    const { llm, seen } = scripted([
      { message: { role: 'assistant', content: 'Release 2735293: succeeded, la suite terminó sin fallos.' } },
      { message: { role: 'assistant', content: 'Release 2735293: rejected (consultado de nuevo).' } },
    ]);
    const { result } = await run(
      { llm, openCode: null, tools: fakeReaders() },
      'Revisa el estado del release 2735293 de la estabilización',
    );
    expect(seen.length).toBe(2);
    expect(JSON.stringify(seen[1].messages)).toContain('No respondas estados de memoria');
    // Tras el aviso, el paso siguiente queda obligado a consultar el estado real.
    expect(seen[1].options.forceTool).toBe('stabilization_status');
    // Razona siempre, menos cuando la herramienta ya está decidida.
    expect(seen.map((call) => !!call.options.thinking)).toEqual([true, false]);
    expect(result?.answer).toContain('rejected');
  });

  it('reenvía el reasoning_content del modelo en el ciclo de herramientas', async () => {
    const tools = fakeReaders();
    const { llm, seen } = scripted([
      {
        message: {
          role: 'assistant',
          content: '',
          reasoning_content: 'Primero busco los planes.',
          tool_calls: [call('search_plans', { query: '8104789' })],
        },
      },
      reply([call('answer', { answer: 'Tienes 1 plan.' })]),
    ]);
    const { result } = await run({ llm, openCode: null, tools }, 'mis planes de la HU 8104789');
    expect(result?.answer).toBe('Tienes 1 plan.');
    const assistant = seen[1].messages.find((m) => m.role === 'assistant' && m.tool_calls?.length);
    expect(assistant?.reasoning_content).toBe('Primero busco los planes.');
    expect(seen[0].options.thinking).toBeTrue();
  });
});
