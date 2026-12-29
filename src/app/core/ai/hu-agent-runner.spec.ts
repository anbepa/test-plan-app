import {
  HuAgentGateway,
  HuAgentHu,
  HuAgentMemory,
  HuAgentRunner,
  annotateNotes,
  asksMatrixEdit,
  joinContinuation,
  claimsMissingProposal,
  compactScenarios,
  looksLikeIntent,
  mergeNotes,
  recentHistory,
} from './hu-agent-runner';
import { ChatMessage } from './code-agent-runner';
import { HU_AGENT_BUDGET } from '../config/hu-agent-prompts.config';
import { renderAgentMarkdown } from '@shared/utils/agent-markdown';

type Call = { name: string; args: any };
type Llm = HuAgentGateway['llm'];

const HU: HuAgentHu = {
  id: '8104789',
  title: 'Cargar archivo de mantenimientos masivos para cambio de comisión',
  description: 'Como ejecutor quiero cargar un XLSX con cambios de comisión.',
  criteria:
    'CA-01 Si el archivo es válido se muestra "Carga exitosa".\nCA-02 Si el porcentaje es mayor a 100 se rechaza.',
  scenarios: '1. Carga exitosa de XLSX (Positivo)\n2. Rechazo por porcentaje > 100 (Negativo)',
};

const MEMORY: HuAgentMemory = {
  technicalContext:
    '[RT-01] CommissionFileValidator.java valida porcentaje <= 100.\n[RT-02] La comisión se lee de tbl_commission_fci en CommissionRepository.java.',
  notes: ['El mensaje "Error en operación:" sale de MaintenanceController.java:88'],
  history: [
    { role: 'user', content: '¿Qué valida CA-02?' },
    { role: 'assistant', content: 'Que el porcentaje no supere 100 (CommissionFileValidator.java).' },
  ],
};

function reply(calls: Call[], content = ''): { message: ChatMessage } {
  return {
    message: {
      role: 'assistant',
      content,
      tool_calls: calls.map((call, i) => ({
        id: `c${Math.random().toString(36).slice(2)}${i}`,
        type: 'function' as const,
        function: { name: call.name, arguments: JSON.stringify(call.args) },
      })),
    },
  };
}

/** LLM guionado: devuelve los turnos en orden y registra qué recibió en cada llamada. */
function scriptedLlm(turns: Array<Call[] | string>) {
  const received: { messages: ChatMessage[]; forceTool?: string; toolNames: string[] }[] = [];
  let i = 0;
  const llm: Llm = async (messages, options) => {
    received.push({
      messages: messages.map((m) => ({ ...m })),
      forceTool: options.forceTool,
      toolNames: (options.tools as any[]).map((t) => t.function.name),
    });
    const turn = turns[Math.min(i++, turns.length - 1)];
    return typeof turn === 'string' ? reply([], turn) : reply(turn);
  };
  return { llm, received };
}

describe('HuAgentRunner · razonamiento', () => {
  it('planifica primero y responde con la memoria sin abrir el código cuando ya alcanza', async () => {
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Revisar la memoria de RT-02'], needs_code: false } }],
      [{ name: 'answer', args: { answer: 'La comisión sale de `tbl_commission_fci` (CommissionRepository.java).' } }],
    ]);
    const openCode = jasmine.createSpy('openCode');
    const events: any[] = [];
    const result = await new HuAgentRunner({ llm, openCode }).ask(
      '¿De qué tabla sale la comisión?',
      HU,
      MEMORY,
      (e) => events.push(e),
      undefined,
      { deep: true },
    );

    // No se fuerza "plan": forzarlo hace que DeepSeek solo vea esa herramienta. Lo pide el prompt.
    expect(received[0].forceTool).toBeUndefined();
    expect(received[0].toolNames).toContain('edit_scenarios');
    expect(String(received[0].messages[0].content)).toContain('PIENSA A FONDO');
    expect(String(received[0].messages[0].content)).toContain('PRIMERA llamada es siempre "plan"');
    expect(openCode).not.toHaveBeenCalled();
    expect(result!.answer).toContain('tbl_commission_fci');
    expect(result!.plan).toEqual(['Revisar la memoria de RT-02']);
    expect(result!.stats.llmCalls).toBe(2);
    expect(events.find((e) => e.type === 'plan')).toEqual({
      type: 'plan',
      steps: ['Revisar la memoria de RT-02'],
      needsCode: false,
    });

    // La memoria viaja en el prompt: contexto técnico, hechos aprendidos y conversación previa.
    const prompt = received[0].messages.map((m) => m.content).join('\n');
    expect(prompt).toContain('CommissionFileValidator.java');
    expect(prompt).toContain('MaintenanceController.java:88');
    expect(prompt).toContain('¿Qué valida CA-02?');
    expect(prompt).toContain('Rechazo por porcentaje > 100');
  });

  it('revisa el código en vivo, encadena herramientas, aprende un hecho y cita las fuentes', async () => {
    const { llm, received } = scriptedLlm([
      [
        {
          name: 'plan',
          args: {
            steps: ['Buscar la consulta en CommissionRepository', 'Leer el rango de la consulta'],
            needs_code: true,
          },
        },
      ],
      [{ name: 'search_code', args: { terms: ['tbl_commission_fci'] } }],
      [
        {
          name: 'read_files',
          args: { files: [{ path: '/src/CommissionRepository.java', start_line: 40, end_line: 60 }] },
        },
      ],
      [
        { name: 'remember', args: { fact: 'La consulta de comisión está en CommissionRepository.java:45' } },
        {
          name: 'answer',
          args: {
            answer: '```sql\nSELECT pct FROM tbl_commission_fci WHERE product_id = :id\n```',
            sources: ['/src/CommissionRepository.java:45'],
          },
        },
      ],
    ]);
    const runTool = jasmine
      .createSpy('runTool')
      .and.callFake(async (name: string) =>
        name === 'search_code'
          ? '/src/CommissionRepository.java:45: SELECT pct FROM tbl_commission_fci WHERE product_id = :id'
          : '45| SELECT pct FROM tbl_commission_fci WHERE product_id = :id',
      );
    const openCode = jasmine.createSpy('openCode').and.resolveTo({ label: 'ms_maintenance', runTool });

    const result = await new HuAgentRunner({ llm, openCode }).ask('¿Qué consulta trae la comisión?', HU, MEMORY);

    expect(openCode).toHaveBeenCalledTimes(1); // se abre una sola vez y se reutiliza
    expect(runTool.calls.allArgs().map((a) => a[0])).toEqual(['search_code', 'read_files']);
    // Lo que devuelve una herramienta llega al siguiente razonamiento del modelo.
    const afterSearch = received[2].messages
      .filter((m) => m.role === 'tool')
      .map((m) => m.content)
      .join('\n');
    expect(afterSearch).toContain('CommissionRepository.java:45');
    expect(result!.answer).toContain('SELECT pct FROM tbl_commission_fci');
    expect(result!.newNotes).toEqual([
      `[${new Date().toISOString().slice(0, 10)}] La consulta de comisión está en CommissionRepository.java:45`,
    ]);
    expect(result!.sources).toContain('/src/CommissionRepository.java:40-60');
    expect(result!.stats.toolCalls).toBe(2);
    expect(received[1].toolNames).toContain('read_files');
    // Cada paso reenvía idéntico lo anterior: así el proveedor lo cobra como repetido.
    received.slice(1).forEach((step, i) => {
      const before = received[i].messages;
      expect(step.messages.slice(0, before.length)).toEqual(before);
    });
  });

  it('sin acceso al código no ofrece herramientas de código y responde con la memoria', async () => {
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Buscar en el código'], needs_code: true } }],
      [{ name: 'search_code', args: { terms: ['x'] } }],
      [{ name: 'answer', args: { answer: 'No pude verificarlo en el código; según la memoria…' } }],
    ]);
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('¿Dónde se valida?', HU, MEMORY);

    expect(received[0].toolNames).not.toContain('search_code');
    const toolReplies = received[2].messages
      .filter((m) => m.role === 'tool')
      .map((m) => m.content)
      .join('\n');
    expect(toolReplies).toContain('No hay acceso al código');
    expect(result!.answer).toContain('No pude verificarlo');
  });

  it('si el código no se puede abrir, lo informa al modelo y sigue con la memoria', async () => {
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Leer el código'], needs_code: true } }],
      [{ name: 'search_code', args: { terms: ['x'] } }],
      [{ name: 'answer', args: { answer: 'Respuesta con la memoria.' } }],
    ]);
    const openCode = jasmine.createSpy('openCode').and.rejectWith(new Error('La HU no tiene PRs vinculados'));
    const result = await new HuAgentRunner({ llm, openCode }).ask('¿Qué hace?', HU, MEMORY);
    expect(
      received[2].messages.some(
        (m) => m.role === 'tool' && String(m.content).includes('La HU no tiene PRs vinculados'),
      ),
    ).toBeTrue();
    expect(result!.answer).toBe('Respuesta con la memoria.');
  });

  it('respeta el presupuesto: al agotarlo obliga a responder', async () => {
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Explorar'], needs_code: true } }],
      ...Array.from({ length: HU_AGENT_BUDGET.maxSteps - 1 }, () => [{ name: 'list_files', args: {} }] as Call[]),
      [{ name: 'answer', args: { answer: 'Lo que alcancé a ver.' } }],
    ]);
    const openCode = jasmine.createSpy('openCode').and.resolveTo({ label: 'repo', runTool: async () => '/a.ts' });
    const result = await new HuAgentRunner({ llm, openCode }).ask('Explora todo', HU, MEMORY);
    const last = received[received.length - 1];
    expect(last.forceTool).toBe('answer');
    expect(received.length).toBe(HU_AGENT_BUDGET.maxSteps + 1);
    expect(result!.answer).toBe('Lo que alcancé a ver.');
  });

  it('si el modelo responde con un texto completo, ese texto es la respuesta', async () => {
    const long = 'Respuesta directa. ' + 'Detalle verificado en el contexto técnico. '.repeat(12);
    const { llm } = scriptedLlm([[{ name: 'plan', args: { steps: ['Responder'], needs_code: false } }], long]);
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('Hola', HU, MEMORY);
    expect(result!.answer).toBe(long.trim());
  });

  it('no se queda en un aviso de intención: sigue revisando el código y luego responde', async () => {
    const runTool = jasmine
      .createSpy('runTool')
      .and.resolveTo(
        'src/app/massive-maintenance/upload.service.ts:42 this.http.post(`${api}/maintenance/commission/massive`, form)',
      );
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Buscar la pantalla', 'Leer el servicio'], needs_code: true } }],
      'Hay una carpeta massive-maintenance. La reviso.',
      [{ name: 'read_files', args: { paths: ['src/app/massive-maintenance/upload.service.ts'] } }],
      [
        {
          name: 'answer',
          args: {
            answer: 'Llama a POST /maintenance/commission/massive (upload.service.ts:42).',
            sources: ['upload.service.ts:42'],
          },
        },
      ],
    ]);
    const result = await new HuAgentRunner({ llm, openCode: async () => ({ label: 'Front', runTool }) }).ask(
      '¿Qué endpoint llama?',
      HU,
      MEMORY,
    );
    expect(result!.answer).toContain('/maintenance/commission/massive');
    expect(runTool).toHaveBeenCalledTimes(1);
    const nudge = received[2].messages[received[2].messages.length - 1];
    expect(nudge.role).toBe('user');
    expect(String(nudge.content)).toContain('llama ahora a la herramienta');
  });

  it('si insiste en texto después del aviso, toma ese texto como respuesta', async () => {
    const { llm } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Responder'], needs_code: false } }],
      'Lo reviso.',
      'No hay más datos.',
    ]);
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('Hola', HU, MEMORY);
    expect(result!.answer).toBe('No hay más datos.');
  });

  it('modifica la matriz: lee el escenario, combina lo que encontró en el código y deja una propuesta (sin guardar)', async () => {
    const cases = [
      {
        title: 'Carga exitosa',
        preconditions: 'Usuario con permisos',
        expectedResults: 'Carga exitosa',
        steps: [
          { numero_paso: 1, accion: 'Ingresar al menú' },
          { numero_paso: 2, accion: 'Cargar el XLSX' },
        ],
      },
      {
        title: 'Rechazo > 100',
        preconditions: '',
        expectedResults: 'Se rechaza',
        steps: [{ numero_paso: 1, accion: 'Cargar XLSX con 120%' }],
      },
    ];
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Leer CP1', 'Anotar la consulta en el paso 2'], needs_code: false } }],
      [{ name: 'read_scenarios', args: { cases: [1] } }],
      [
        {
          name: 'edit_scenarios',
          args: {
            operations: [
              {
                op: 'append_text',
                case: 1,
                step: 2,
                field: 'step',
                text: 'Verificar en BD con la consulta de RT-02 (tbl_commission_fci).',
              },
            ],
          },
        },
      ],
      [
        {
          name: 'answer',
          args: { answer: 'Te propuse anotar el paso 2 del CP1 con la consulta. Revísala y aplícala.' },
        },
      ],
    ]);
    const events: any[] = [];
    const result = await new HuAgentRunner({ llm, openCode: null }).ask(
      'Agrega al CP1 paso 2 la consulta de la comisión',
      { ...HU, cases },
      MEMORY,
      (e) => events.push(e),
    );

    const readResult = received[2].messages[received[2].messages.length - 1];
    expect(String(readResult.content)).toContain('2. Cargar el XLSX');
    expect(result!.proposal!.status).toBe('pending');
    expect(result!.proposal!.cases![0].steps[1].accion).toBe(
      'Cargar el XLSX. Verificar en BD con la consulta de RT-02 (tbl_commission_fci).',
    );
    expect(result!.proposal!.changes[0].target).toBe('CP1 · paso 2');
    expect(cases[0].steps[1].accion).toBe('Cargar el XLSX'); // la matriz real no se toca hasta aplicar
    expect(events.some((e) => e.type === 'proposal')).toBeTrue();
  });

  it('si la edición es inválida, recibe el error, corrige y propone', async () => {
    const cases = [
      { title: 'Único', preconditions: '', expectedResults: '', steps: [{ numero_paso: 1, accion: 'Paso' }] },
    ];
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Borrar el paso 3'], needs_code: false } }],
      [{ name: 'edit_scenarios', args: { operations: [{ op: 'delete_step', case: 1, step: 3 }] } }],
      [{ name: 'edit_scenarios', args: { operations: [{ op: 'add_step', case: 1, text: 'Validar el log' }] } }],
      [{ name: 'answer', args: { answer: 'El CP1 no tiene paso 3; propuse agregar la validación al final.' } }],
    ]);
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('Borra el paso 3', { ...HU, cases }, MEMORY);
    expect(String(received[2].messages[received[2].messages.length - 1].content)).toContain(
      'No se aplicó ninguna operación',
    );
    expect(result!.proposal!.changes.length).toBe(1);
    expect(result!.proposal!.cases![0].steps.map((s) => s.accion)).toEqual(['Paso', 'Validar el log']);
  });

  it('si dice que no tiene las herramientas de la matriz, se le recuerda que sí y emite la propuesta', async () => {
    const cases = [
      {
        title: 'Carga',
        preconditions: 'Usuario QA + radicado 2612090021',
        expectedResults: 'OK',
        steps: [{ numero_paso: 1, accion: 'Cargar la factura 912912555' }],
      },
    ];
    const { llm, received } = scriptedLlm([
      [
        {
          name: 'plan',
          args: { steps: ['Leer CP1 con read_scenarios', 'Quitar la data con edit_scenarios'], needs_code: false },
        },
      ],
      'Registré el plan, pero en este turno no tengo disponible read_scenarios / edit_scenarios, así que no alcancé a emitir la propuesta.',
      [{ name: 'read_scenarios', args: {} }],
      [{ name: 'edit_scenarios', args: { operations: [{ op: 'update_case', case: 1, preconditions: 'Usuario QA' }] } }],
      [
        {
          name: 'answer',
          args: {
            answer: 'Propuse quitar el radicado de las precondiciones del CP1. Revísalo y aplícalo con el botón.',
          },
        },
      ],
    ]);
    const result = await new HuAgentRunner({ llm, openCode: null }).ask(
      'quitar la data de prueba',
      { ...HU, cases },
      MEMORY,
      () => {},
      () => false,
      { deep: true },
    );
    expect(String(received[2].messages[received[2].messages.length - 1].content)).toContain(
      'SÍ tienes read_scenarios y edit_scenarios',
    );
    expect(result!.proposal!.changes.length).toBe(1);
    expect(result!.answer).toContain('Propuse quitar el radicado');
  });

  it('si dice que propuso cambios sin haberlos registrado, se le pide registrarlos (una sola vez)', async () => {
    const { llm, received } = scriptedLlm([
      [
        {
          name: 'answer',
          args: {
            answer: 'Apliqué el criterio a los 15 escenarios. No está aplicado: revísalo y aplícalo con el botón.',
          },
        },
      ],
      [
        {
          name: 'answer',
          args: {
            answer: 'Apliqué el criterio a los 15 escenarios. No está aplicado: revísalo y aplícalo con el botón.',
          },
        },
      ],
    ]);
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('a todos', HU, MEMORY);
    expect(received.length).toBe(2);
    expect(String(received[1].messages[received[1].messages.length - 1].content)).toContain(
      'no registraste ninguna propuesta',
    );
    expect(result!.answer).toContain('15 escenarios');
  });

  it('si el presupuesto se agota antes de emitir la edición pedida, da pasos extra sin código para emitirla', async () => {
    const cases = [
      {
        title: 'Carga',
        preconditions: 'Usuario QA',
        expectedResults: 'OK',
        steps: [{ numero_paso: 1, accion: 'Cargar' }],
      },
    ];
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Verificar el código', 'Emitir edit_scenarios'], needs_code: true } }],
      ...Array.from({ length: HU_AGENT_BUDGET.maxSteps - 1 }, () => [{ name: 'list_files', args: {} }] as Call[]),
      [{ name: 'list_files', args: {} }],
      [{ name: 'edit_scenarios', args: { operations: [{ op: 'update_case', case: 1, title: 'Carga simplificada' }] } }],
      [{ name: 'answer', args: { answer: 'Propuse cambiar el título del CP1. Revísalo y aplícalo con el botón.' } }],
    ]);
    const runTool = jasmine.createSpy('runTool').and.resolveTo('/a.ts');
    const openCode = jasmine.createSpy('openCode').and.resolveTo({ label: 'repo', runTool });
    const result = await new HuAgentRunner({ llm, openCode }).ask(
      'Deja el CP1 con el título simplificado',
      { ...HU, cases },
      MEMORY,
    );

    const graceCall = received[HU_AGENT_BUDGET.maxSteps];
    expect(graceCall.forceTool).toBeUndefined();
    expect(graceCall.messages.map((m) => String(m.content)).join('\n')).toContain('emite ahora la propuesta');
    expect(runTool).toHaveBeenCalledTimes(HU_AGENT_BUDGET.maxSteps - 1); // en los pasos extra no se lee código
    expect(result!.proposal!.changes.length).toBe(1);
    expect(result!.answer).toContain('Propuse cambiar el título');
  });

  it('reconoce cuándo el QA pide cambiar la matriz', () => {
    expect(asksMatrixEdit('dejarlos en la matriz de pruebas')).toBeTrue();
    expect(asksMatrixEdit('estos son los escenarios que deben quedar en el plan: 1. Crear… quitar el CP3')).toBeTrue();
    expect(asksMatrixEdit('Agrega al CP2 un paso de BD')).toBeTrue();
    expect(asksMatrixEdit('¿De qué tabla sale la comisión?')).toBeFalse();
  });

  it('distingue un pedido de cambio de una pregunta que solo menciona un verbo parecido', () => {
    const orders = [
      'Al CP2 y al CP3 agrégales un paso final con la consulta',
      'y en el CP5 pasa lo mismo, ajústalo también',
      'Borra todos los escenarios y déjame solo uno que cubra todo',
      'En el CP3 cambia el mensaje por «Error»',
      '¿Puedes quitarle el paso 4 al CP1?',
      'Necesito eliminar los escenarios repetidos',
      'Agregue un escenario negativo para CA-02',
    ];
    const questions = [
      'Dame los INSERT o la receta para dejar lista la data del CP2 desde cero',
      '¿y para el CP7 qué cambia?',
      'El CP4 me falla: aprobé con un valor mayor al saldo y sí dejó continuar. ¿Qué reviso?',
      '¿Qué otras pantallas se pueden dañar por el cambio de esta HU y que no estén en la matriz?',
      '¿Quién crea el registro que valida el CP3?',
    ];
    orders.forEach((text) => expect(asksMatrixEdit(text)).withContext(text).toBeTrue());
    questions.forEach((text) => expect(asksMatrixEdit(text)).withContext(text).toBeFalse());
  });

  it('reconoce cuándo la respuesta habla de una propuesta que no existe', () => {
    expect(claimsMissingProposal('En este turno no tengo disponible `read_scenarios`.')).toBeTrue();
    expect(claimsMissingProposal('La propuesta no llegó a emitirse.')).toBeTrue();
    expect(
      claimsMissingProposal(
        'No pude escribir en la matriz: la herramienta de edición de escenarios no está disponible en esta ejecución (solo tengo `plan`).',
      ),
    ).toBeTrue();
    expect(claimsMissingProposal('Propuse 15 cambios. Revísalo y aplícalo con el botón.')).toBeTrue();
    // Con una propuesta pendiente de un turno anterior, pedir que la aplique es correcto.
    expect(claimsMissingProposal('Ya está la propuesta: aplícala con el botón.', true)).toBeFalse();
    expect(claimsMissingProposal('El CP2 valida el rechazo por porcentaje mayor a 100.')).toBeFalse();
  });

  it('sin cambios no hay propuesta, y el historial le cuenta al modelo qué pasó con las anteriores', async () => {
    const { llm, received } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['Responder'], needs_code: false } }],
      [{ name: 'answer', args: { answer: 'Listo.' } }],
    ]);
    const memory: HuAgentMemory = {
      ...MEMORY,
      history: [
        { role: 'user', content: 'Borra el CP2' },
        {
          role: 'assistant',
          content: 'Propuse borrarlo.',
          proposal: {
            changes: [{ kind: 'delete', target: 'CP2', detail: 'Elimina el escenario «B»' }],
            baseSignature: 'x',
            status: 'applied',
          },
        },
      ],
    };
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('¿Qué cambiaste?', HU, memory);
    expect(result!.proposal).toBeUndefined();
    const prompt = received[0].messages.map((m) => m.content).join('\n');
    expect(prompt).toContain('el QA la aplicó y ya está guardada');
    expect(prompt).toContain('CP2: Elimina el escenario «B»');
  });

  it('esfuerzo según la pregunta: no fuerza el plan y una pregunta simple se responde en una sola llamada', async () => {
    const { llm, received } = scriptedLlm(['El CP2 verifica que se rechace un porcentaje mayor a 100.']);
    const openCode = jasmine.createSpy('openCode');
    const result = await new HuAgentRunner({ llm, openCode }).ask('¿Qué valida el CP2?', HU, MEMORY);
    expect(received.length).toBe(1);
    expect(received[0].forceTool).toBeUndefined();
    expect(String(received[0].messages[0].content)).toContain('ESFUERZO SEGÚN LA PREGUNTA');
    expect(result!.answer).toBe('El CP2 verifica que se rechace un porcentaje mayor a 100.');
    expect(result!.stats.llmCalls).toBe(1);
    expect(result!.stats.deep).toBeUndefined();
    expect(openCode).not.toHaveBeenCalled();
  });

  it('modo rápido: si la pregunta lo necesita, igual investiga en el código', async () => {
    const runTool = jasmine.createSpy('runTool').and.resolveTo('Repo.java:10 SELECT * FROM tbl_commission_fci');
    const { llm } = scriptedLlm([
      [{ name: 'search_code', args: { query: 'tbl_commission_fci' } }],
      [{ name: 'answer', args: { answer: 'Sale de `tbl_commission_fci` (Repo.java:10).' } }],
    ]);
    const result = await new HuAgentRunner({ llm, openCode: async () => ({ label: 'Back', runTool }) }).ask(
      '¿Qué consulta usa?',
      HU,
      MEMORY,
    );
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(result!.answer).toContain('tbl_commission_fci');
  });

  it('transmite el borrador de la respuesta y suma los tokens leídos de caché', async () => {
    const llm: Llm = async (_messages, options) => {
      options.onText?.('Sale de');
      options.onText?.('Sale de `tbl_x`.');
      return {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'a', type: 'function', function: { name: 'answer', arguments: '{"answer":"Sale de `tbl_x`."}' } },
          ],
        } as any,
        usage: { prompt_tokens: 5000, completion_tokens: 20, prompt_cache_hit_tokens: 4096 },
      };
    };
    const events: any[] = [];
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('¿De dónde sale?', HU, MEMORY, (e) =>
      events.push(e),
    );
    expect(events.filter((e) => e.type === 'draft').map((e) => e.text)).toEqual(['', 'Sale de', 'Sale de `tbl_x`.']);
    expect(result!.stats.cachedTokens).toBe(4096);
  });

  it('el historial viaja recortado', () => {
    const history = [
      { role: 'user' as const, content: 'q'.repeat(3000) },
      { role: 'assistant' as const, content: 'a'.repeat(6000) },
      { role: 'user' as const, content: 'Q'.repeat(3000) },
      { role: 'assistant' as const, content: 'A'.repeat(10000) },
    ];
    const out = recentHistory(history, 4);
    expect(String(out[0].content).length).toBeLessThan(HU_AGENT_BUDGET.historyQuestionChars + 40);
    expect(String(out[1].content).length).toBeLessThan(HU_AGENT_BUDGET.historyAnswerChars + 40);
    // El último intercambio (p. ej. la lista de escenarios del QA y el borrador del agente) viaja completo.
    expect(String(out[2].content).length).toBe(3000);
    expect(String(out[3].content).length).toBe(10000);
  });

  it('distingue un aviso de intención de una respuesta corta', () => {
    expect(looksLikeIntent('Hay una carpeta massive-maintenance. La reviso.')).toBeTrue();
    expect(looksLikeIntent('Voy a buscar el servicio.')).toBeTrue();
    expect(looksLikeIntent('Encontré esto:')).toBeTrue();
    expect(looksLikeIntent('El CP2 verifica el rechazo por porcentaje.')).toBeFalse();
    expect(looksLikeIntent('Sí, aplica a la carga masiva.')).toBeFalse();
  });

  it('no guarda dos veces el mismo hecho', async () => {
    const { llm } = scriptedLlm([
      [{ name: 'plan', args: { steps: ['x'], needs_code: false } }],
      [
        { name: 'remember', args: { fact: 'El mensaje "Error en operación:" sale de MaintenanceController.java:88' } },
        { name: 'answer', args: { answer: 'ok' } },
      ],
    ]);
    const today = new Date().toISOString().slice(0, 10);
    const memory = {
      ...MEMORY,
      notes: [`[${today}] El mensaje "Error en operación:" sale de MaintenanceController.java:88`],
    };
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('?', HU, memory);
    expect(result!.newNotes).toEqual([]);
  });

  it('marca para verificar los hechos viejos y renueva la fecha si el agente los vuelve a confirmar', async () => {
    const { llm, received } = scriptedLlm([
      [
        { name: 'remember', args: { fact: 'El mensaje "Error en operación:" sale de MaintenanceController.java:88' } },
        { name: 'answer', args: { answer: 'ok' } },
      ],
    ]);
    const memory = {
      ...MEMORY,
      contextUpdatedAt: '2026-12-10T10:00:00Z',
      notes: ['[2026-12-01] El mensaje "Error en operación:" sale de MaintenanceController.java:88'],
    };
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('?', HU, memory);
    expect(String(received[0].messages[1].content)).toContain('⚠ verificar (anterior al último contexto técnico)');
    expect(result!.newNotes.length).toBe(1);
    expect(mergeNotes(memory.notes, result!.newNotes)).toEqual(result!.newNotes); // reemplaza al viejo
  });

  it('annotateNotes: sin fecha, anterior al contexto o de más de 30 días', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const notes = ['sin fecha', '[2026-12-14] reciente', '[2026-12-01] antes del contexto', '[2026-10-01] viejo'];
    const out = annotateNotes(notes, '2026-12-05T00:00:00Z', now);
    expect(out[0]).toContain('⚠ verificar (sin fecha)');
    expect(out[1]).toBe('[2026-12-14] reciente');
    expect(out[2]).toContain('anterior al último contexto técnico');
    expect(annotateNotes(['[2026-10-01] viejo'], null, now)[0]).toContain('más de 30 días');
  });

  it('se puede cancelar', async () => {
    const { llm } = scriptedLlm([[{ name: 'plan', args: { steps: ['x'], needs_code: false } }]]);
    const result = await new HuAgentRunner({ llm, openCode: null }).ask(
      '?',
      HU,
      MEMORY,
      () => {},
      () => true,
    );
    expect(result).toBeNull();
  });
});

describe('HuAgentRunner · memoria y formato', () => {
  it('mergeNotes pone primero lo nuevo, sin duplicados y con tope', () => {
    expect(mergeNotes(['a', 'B'], ['b', 'c'], 3)).toEqual(['b', 'c', 'a']);
  });

  it('recentHistory conserva solo los últimos turnos', () => {
    const history = Array.from({ length: 10 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: `t${i}`,
    }));
    expect(recentHistory(history, 2).map((m) => m.content)).toEqual(['t6', 't7', 't8', 't9']);
  });

  it('compactScenarios resume título y resultado esperado', () => {
    expect(compactScenarios([{ title: 'Carga OK', expectedResults: 'Muestra\n"Carga exitosa"' }])).toBe(
      '1. Carga OK → Muestra "Carga exitosa"',
    );
  });

  it('el markdown del agente escapa HTML y formatea código', () => {
    const html = renderAgentMarkdown(
      '**Tabla** `tbl_x`\n```sql\nSELECT 1 WHERE a < 2\n```\n- <script>alert(1)</script>',
    );
    expect(html).toContain('<strong>Tabla</strong>');
    expect(html).toContain('<code>tbl_x</code>');
    expect(html).toContain('<pre class="md-code" data-lang="sql"><code>SELECT 1 WHERE a &lt; 2</code></pre>');
    expect(html).not.toContain('<script>');
  });
});

describe('HuAgentRunner · respuestas largas que se cortan', () => {
  const long = (n: number) => 'Mapa E2E con diagramas. '.repeat(n);

  it('si la respuesta se corta pide continuar y une los pedazos sin repetir', async () => {
    const first = `${long(30)}\n\`\`\`sql\nSELECT COUNT(*) AS`;
    const calls: ChatMessage[][] = [];
    const llm: Llm = async (messages) => {
      calls.push(messages);
      if (calls.length === 1) return { message: { role: 'assistant', content: first }, truncated: true };
      return {
        message: {
          role: 'assistant',
          content: 'SELECT COUNT(*) AS total\nFROM tbl_maintenance;\n```\n### Fuentes\n- A → x.java:1',
        },
        truncated: false,
      };
    };
    const events: any[] = [];
    const result = await new HuAgentRunner({ llm, openCode: null }).ask(
      'Flujo E2E',
      HU,
      MEMORY,
      (e) => events.push(e),
      undefined,
      { deep: false },
    );
    expect(calls.length).toBe(2);
    expect(String(calls[1][calls[1].length - 1].content)).toContain('se cortó');
    expect(result!.answer).toContain('SELECT COUNT(*) AS total\nFROM tbl_maintenance;');
    expect(result!.answer.match(/SELECT COUNT/g)!.length).toBe(1);
    expect(result!.answer).toContain('### Fuentes');
    expect(result!.stats.llmCalls).toBe(2);
    expect(events.some((e) => e.type === 'progress' && /continuando/.test(e.message))).toBeTrue();
  });

  it('un corte al comienzo también se continúa; si no se puede completar, lo dice', async () => {
    let n = 0;
    const llm: Llm = async () => {
      if (++n > 1) throw new Error('sin red');
      return { message: { role: 'assistant', content: 'Empiezo a respon' }, truncated: true };
    };
    const result = await new HuAgentRunner({ llm, openCode: null }).ask(
      'Resume',
      HU,
      MEMORY,
      () => undefined,
      undefined,
      {
        deep: false,
      },
    );
    expect(n).toBe(2);
    expect(result!.answer).toMatch(/^Empiezo a respon[^]*quedó cortada/);
  });

  it('también continúa cuando el corte llega dentro de la herramienta answer', async () => {
    let n = 0;
    const llm: Llm = async () => {
      n++;
      if (n === 1)
        return {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1',
                type: 'function',
                function: { name: 'answer', arguments: `{"answer": "${long(30)}fin del primer` },
              },
            ],
          } as any,
          truncated: true,
        };
      return { message: { role: 'assistant', content: ' tramo y segundo tramo.' }, truncated: false };
    };
    const result = await new HuAgentRunner({ llm, openCode: null }).ask('Flujo E2E', HU, MEMORY, () => {}, undefined, {
      deep: false,
    });
    expect(result!.answer.endsWith('fin del primer tramo y segundo tramo.')).toBeTrue();
  });

  it('joinContinuation quita el solape y respeta el corte a mitad de línea', () => {
    expect(joinContinuation('FROM tbl_maintenance WHERE id = 1', 'tbl_maintenance WHERE id = 1;\n```')).toBe(
      'FROM tbl_maintenance WHERE id = 1;\n```',
    );
    expect(joinContinuation('SELECT COUNT(*) AS', ' total')).toBe('SELECT COUNT(*) AS total');
  });
});
