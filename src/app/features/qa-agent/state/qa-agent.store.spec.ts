import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import type {
  QaAgentAnswer,
  QaAgentPause,
  QaAgentStreamEvent,
  QaChatFile,
  QaConversation,
  QaPendingAction,
} from '@core/ai/qa-agent/qa-agent.models';
import { ToastService } from '@core/services/toast.service';
import { QaAgentStore } from './qa-agent.store';

const ANSWER: QaAgentAnswer = {
  answer: 'Tienes 1 plan.',
  sources: [],
  plan: [],
  stats: { llmCalls: 1, toolCalls: 1, promptTokens: 10, completionTokens: 5, durationMs: 100 },
  context: { facts: [], domains: ['plan'] },
};

function conversation(id = 'c1'): QaConversation {
  return { id, title: 'Pregunta', updatedAt: 'u', messages: [], context: { facts: [], domains: [] } };
}

/** Servicio falso: `ask` emite los eventos dados (puede esperar a que se cancele). */
function fakeService(events: QaAgentStreamEvent[], options: { waitAbort?: boolean; fail?: boolean } = {}) {
  const attachments = signal<readonly QaChatFile[]>([]);
  const deepSeen: boolean[] = [];
  return {
    deepSeen,
    attachments,
    attach: jasmine.createSpy('attach').and.callFake((f: QaChatFile) => attachments.update((l) => [...l, f])),
    removeAttachment: jasmine
      .createSpy('removeAttachment')
      .and.callFake((name: string) => attachments.update((l) => l.filter((f) => f.name !== name))),
    clearAttachments: jasmine.createSpy('clearAttachments').and.callFake(() => attachments.set([])),
    listConversations: jasmine.createSpy('list').and.resolveTo([{ id: 'c0', title: 'Vieja', updatedAt: 'u' }]),
    openConversation: jasmine.createSpy('open').and.callFake(async (id: string) => conversation(id)),
    createConversation: jasmine.createSpy('create').and.callFake(async () => conversation()),
    saveConversation: jasmine.createSpy('save').and.resolveTo(),
    deleteConversation: jasmine.createSpy('delete').and.resolveTo(),
    applyAnswer: (c: QaConversation, question: string, result: QaAgentAnswer): QaConversation => ({
      ...c,
      context: result.context,
      messages: [
        ...c.messages,
        { role: 'user', content: question, at: '' },
        { role: 'assistant', content: result.answer, at: '' },
      ],
    }),
    async *ask(_q: string, _c: QaConversation, signal: AbortSignal, deep = false): AsyncGenerator<QaAgentStreamEvent> {
      deepSeen.push(deep);
      for (const event of events) yield event;
      if (options.fail) throw new Error('sin proveedor');
      if (options.waitAbort) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    },
    resume: jasmine.createSpy('resume').and.callFake(async function* (): AsyncGenerator<QaAgentStreamEvent> {
      yield { type: 'done', result: { ...ANSWER, answer: 'Plan creado.' } };
    }),
    discard: jasmine.createSpy('discard').and.resolveTo(),
    decision: jasmine
      .createSpy('decision')
      .and.callFake(
        (action: QaPendingAction, approved: boolean, extra: { editedArgs?: unknown; confirmed?: boolean }) => ({
          id: action.id,
          approved,
          argsHash: extra.editedArgs ? 'edited' : action.argsHash,
          ...(extra.editedArgs ? { editedArgs: extra.editedArgs } : {}),
        }),
      ),
  };
}

const PAUSE: QaAgentPause = {
  threadId: 't1',
  actions: [
    {
      id: 'a1',
      tool: 'create_test_plan',
      kind: 'write',
      args: { name: 'Plan' },
      argsHash: 'h1',
      title: 'Crear Test Plan',
      details: [{ key: 'name', label: 'Nombre', value: 'Plan', editable: true }],
    },
  ],
};

function setup(service: ReturnType<typeof fakeService>) {
  const toast = jasmine.createSpyObj<ToastService>('toast', ['error', 'success']);
  TestBed.configureTestingModule({
    providers: [
      QaAgentStore,
      { provide: QaAgentService, useValue: service },
      { provide: ToastService, useValue: toast },
    ],
  });
  return { store: TestBed.inject(QaAgentStore), toast };
}

describe('QaAgentStore', () => {
  beforeEach(() => localStorage.removeItem('qa-agent-deep'));
  afterEach(() => localStorage.removeItem('qa-agent-deep'));

  it('Profundo se recuerda en el navegador y viaja con cada pregunta', async () => {
    const service = fakeService([{ type: 'done', result: ANSWER }]);
    const { store } = setup(service);
    expect(store.deep()).toBeFalse();
    await store.send('uno');
    store.toggleDeep();
    expect(store.deep()).toBeTrue();
    expect(localStorage.getItem('qa-agent-deep')).toBe('1');
    await store.send('dos');
    expect(service.deepSeen).toEqual([false, true]);
  });

  it('carga las conversaciones', async () => {
    const { store } = setup(fakeService([]));
    await store.loadConversations();
    expect(store.conversations().map((c) => c.id)).toEqual(['c0']);
    expect(store.loadingList()).toBeFalse();
  });

  it('send crea la conversación, muestra el avance y guarda la respuesta', async () => {
    const service = fakeService([
      { type: 'domains', domains: ['plan'] },
      { type: 'tool', message: 'Buscando planes' },
      { type: 'done', result: ANSWER },
    ]);
    const { store } = setup(service);
    const sending = store.send('¿Qué planes tengo?');
    expect(store.isRunning()).toBeTrue();
    expect(store.run()?.question).toBe('¿Qué planes tengo?');
    await sending;
    expect(service.createConversation).toHaveBeenCalledWith('¿Qué planes tengo?');
    expect(store.isRunning()).toBeFalse();
    expect(store.turns().map((t) => t.content)).toEqual(['¿Qué planes tengo?', 'Tienes 1 plan.']);
    expect(store.domains()).toEqual(['plan']);
    expect(service.saveConversation).toHaveBeenCalled();
    expect(store.conversations()[0].id).toBe('c1');
  });

  it('cancel detiene la respuesta, no guarda y devuelve el pedido a la caja', async () => {
    const service = fakeService([{ type: 'progress', message: 'Pensando…' }], { waitAbort: true });
    const { store } = setup(service);
    const sending = store.send('pregunta larga');
    await new Promise((r) => setTimeout(r));
    store.cancel();
    await sending;
    expect(store.isRunning()).toBeFalse();
    expect(store.question()).toBe('pregunta larga');
    expect(service.saveConversation).not.toHaveBeenCalled();
  });

  it('un error del agente se muestra y conserva el pedido', async () => {
    const { store } = setup(fakeService([], { fail: true }));
    await store.send('hola');
    expect(store.runError()).toContain('sin proveedor');
    expect(store.question()).toBe('hola');
    expect(store.conversations().map((c) => c.id)).toEqual(['c1']);
  });

  it('no envía pedidos vacíos ni dos a la vez', async () => {
    const service = fakeService([{ type: 'done', result: ANSWER }]);
    const { store } = setup(service);
    await store.send('   ');
    expect(service.createConversation).not.toHaveBeenCalled();
    const first = store.send('uno');
    await store.send('dos');
    await first;
    expect(service.createConversation).toHaveBeenCalledTimes(1);
  });

  it('abre y elimina conversaciones', async () => {
    const service = fakeService([]);
    const { store } = setup(service);
    await store.loadConversations();
    await store.openConversation('c0');
    expect(store.activeId()).toBe('c0');
    await store.deleteConversation('c0');
    expect(store.conversations()).toEqual([]);
    expect(store.conversation()).toBeNull();
  });

  describe('aprobaciones', () => {
    it('la pausa muestra la tarjeta y bloquea nuevos envíos', async () => {
      const service = fakeService([{ type: 'approval', pause: PAUSE }]);
      const { store } = setup(service);
      await store.send('Crea el plan');
      expect(store.awaitingApproval()).toBeTrue();
      expect(store.approval()?.question).toBe('Crea el plan');
      expect(store.isRunning()).toBeFalse();
      await store.send('otra cosa');
      expect(service.createConversation).toHaveBeenCalledTimes(1);
    });

    it('mientras espera la aprobación, la pregunta sigue visible en el chat', async () => {
      const { store } = setup(fakeService([{ type: 'approval', pause: PAUSE }]));
      await store.send('Crea el plan');
      expect(store.run()?.question).toBe('Crea el plan');
    });

    it('decide reanuda con las decisiones (incluye lo editado) y guarda la respuesta', async () => {
      const service = fakeService([{ type: 'approval', pause: PAUSE }]);
      const { store } = setup(service);
      await store.send('Crea el plan');
      await store.decide([{ id: 'a1', approved: true, edited: { name: 'Plan 2' } }]);
      expect(service.decision).toHaveBeenCalledWith(PAUSE.actions[0], true, {
        editedArgs: { name: 'Plan 2' },
        confirmed: undefined,
      });
      const decisions = service.resume.calls.mostRecent().args[2];
      expect(decisions).toEqual([{ id: 'a1', approved: true, argsHash: 'edited', editedArgs: { name: 'Plan 2' } }]);
      expect(store.awaitingApproval()).toBeFalse();
      expect(store.turns().at(-1)?.content).toBe('Plan creado.');
    });

    it('cancelar con una aprobación pendiente la descarta y devuelve el pedido', async () => {
      const service = fakeService([{ type: 'approval', pause: PAUSE }]);
      const { store } = setup(service);
      await store.send('Crea el plan');
      store.cancel();
      await Promise.resolve();
      expect(service.discard).toHaveBeenCalled();
      expect(store.awaitingApproval()).toBeFalse();
      expect(store.question()).toBe('Crea el plan');
      expect(service.resume).not.toHaveBeenCalled();
    });

    it('abrir otra conversación descarta la aprobación pendiente', async () => {
      const service = fakeService([{ type: 'approval', pause: PAUSE }]);
      const { store } = setup(service);
      await store.send('Crea el plan');
      await store.openConversation('c9');
      expect(service.discard).toHaveBeenCalled();
      expect(store.awaitingApproval()).toBeFalse();
    });
  });

  describe('fase 6: pantallas preparadas y archivos del chat', () => {
    it('un evento handoff deja el botón listo y una nueva pregunta lo limpia', async () => {
      const handoff = {
        label: 'Abrir carga de evidencias',
        url: '/viewer/execute-plan',
        state: { evidencePlanId: '7' },
      };
      const service = fakeService([
        { type: 'handoff', handoff },
        { type: 'done', result: ANSWER },
      ]);
      const { store } = setup(service);
      await store.send('Carga las evidencias');
      expect(store.handoff()).toEqual(handoff);
      store.newConversation();
      expect(store.handoff()).toBeNull();
      expect(service.clearAttachments).toHaveBeenCalled();
    });

    it('attachFile lee el archivo en base64 y lo agrega al chat', async () => {
      const service = fakeService([]);
      const { store } = setup(service);
      await store.attachFile(new File(['hola'], 'nota.txt', { type: 'text/plain' }));
      expect(store.attachments()).toEqual([{ name: 'nota.txt', size: 4, type: 'text/plain', base64: 'aG9sYQ==' }]);
      store.removeAttachment('nota.txt');
      expect(store.attachments()).toEqual([]);
    });
  });
});
