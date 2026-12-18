import { TestBed } from '@angular/core/testing';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import type { QaAgentAnswer, QaAgentStreamEvent, QaConversation } from '@core/ai/qa-agent/qa-agent.models';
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
  return {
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
    async *ask(_q: string, _c: QaConversation, signal: AbortSignal): AsyncGenerator<QaAgentStreamEvent> {
      for (const event of events) yield event;
      if (options.fail) throw new Error('sin proveedor');
      if (options.waitAbort) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    },
  };
}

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
});
