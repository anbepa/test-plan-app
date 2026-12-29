import { ToastService } from '@core/services/toast.service';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { CopilotModelService } from '@core/ai/copilot-model.service';
import { DEFAULT_QA_AGENT_PROMPTS, QaAgentPromptsService } from '@core/ai/qa-agent/qa-agent-prompts.service';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import type { QaAgentPause, QaAgentStreamEvent, QaChatFile } from '@core/ai/qa-agent/qa-agent.models';
import { QaAgentStore } from '../state/qa-agent.store';
import { QaAgentPageComponent } from './qa-agent-page.component';

describe('QaAgentPageComponent', () => {
  function setup() {
    const attachments = signal<readonly QaChatFile[]>([]);
    const service = {
      attachments,
      attach: (file: QaChatFile) => attachments.update((list) => [...list, file]),
      clearAttachments: () => undefined,
      listConversations: jasmine
        .createSpy('list')
        .and.resolveTo([{ id: 'c1', title: 'Planes', updatedAt: '2026-12-18T10:00:00Z' }]),
      openConversation: jasmine.createSpy('open').and.resolveTo({
        id: 'c1',
        title: 'Planes',
        updatedAt: '2026-12-18T10:00:00Z',
        messages: [
          { role: 'user', content: '¿Qué planes tengo?', at: '' },
          { role: 'assistant', content: 'Tienes **1** plan.', at: '' },
        ],
        context: { facts: [], domains: ['plan'] },
      }),
      createConversation: jasmine.createSpy('create').and.resolveTo({
        id: 'c2',
        title: '',
        messages: [],
        context: { facts: [], domains: [] },
      }),
      ask: jasmine.createSpy('ask').and.callFake(async function* (): AsyncGenerator<QaAgentStreamEvent> {
        /* sin eventos */
      }),
    };
    const prompts = {
      prompts$: new BehaviorSubject(DEFAULT_QA_AGENT_PROMPTS),
      load: jasmine.createSpy('load').and.resolveTo(DEFAULT_QA_AGENT_PROMPTS),
    };
    TestBed.configureTestingModule({
      imports: [QaAgentPageComponent],
      providers: [
        provideRouter([]),
        { provide: QaAgentService, useValue: service },
        { provide: QaAgentPromptsService, useValue: prompts },
        { provide: CopilotModelService, useValue: { active: signal(false) } },
      ],
    });
    const fixture = TestBed.createComponent(QaAgentPageComponent);
    return { fixture, service, prompts, el: fixture.nativeElement as HTMLElement };
  }

  it('pegar capturas las adjunta con un nombre propio; pegar celdas de Excel sigue siendo texto', async () => {
    const { fixture, service, el } = setup();
    fixture.detectChanges();
    await fixture.whenStable();
    const paste = async (files: File[], text = '') => {
      const data = new DataTransfer();
      files.forEach((file) => data.items.add(file));
      if (text) data.setData('text/plain', text);
      el.querySelector('app-agent-input')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    };
    const capture = () => new File(['x'], 'image.png', { type: 'image/png' });
    await paste([capture()]);
    await paste([capture()]);
    await paste([capture()], 'nit\tvalor');
    expect(service.attachments().map(({ name }) => name)).toEqual(['captura_1.png', 'captura_2.png']);
  });

  it('adjunta hasta 20 archivos y avisa una sola vez de los que quedaron por fuera', async () => {
    const { fixture, service, el } = setup();
    fixture.detectChanges();
    await fixture.whenStable();
    const errors = spyOn(TestBed.inject(ToastService), 'error');
    const data = new DataTransfer();
    for (let i = 0; i < 23; i++) data.items.add(new File(['x'], `f${i}.txt`));
    const huge = new File(['x'], 'grande.log');
    Object.defineProperty(huge, 'size', { value: 11 * 1024 * 1024 });
    const input = el.querySelector<HTMLInputElement>('[data-testid="qa-agent-input-files"]')!;
    Object.defineProperty(input, 'files', { value: [...Array.from(data.files), huge] });
    input.dispatchEvent(new Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(service.attachments().length).toBe(20);
    expect(errors.calls.allArgs().map(([message]) => message)).toEqual([
      '«grande.log» supera los 10 MB.',
      'Se pueden adjuntar 20 archivos a la vez: 3 quedaron por fuera.',
    ]);
  });

  it('carga la lista, muestra los prompts del usuario y abre una conversación', async () => {
    const { fixture, service, prompts, el } = setup();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.listConversations).toHaveBeenCalled();
    expect(el.querySelector('h1')?.textContent).toContain('Agente de QA');
    expect(prompts.load).toHaveBeenCalled();
    expect(el.querySelectorAll('.prompt-chip').length).toBe(10);
    expect(el.querySelector('.prompt-manage')?.getAttribute('href')).toBe('/configuracion?seccion=qaPrompts');

    (el.querySelector('.open') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.openConversation).toHaveBeenCalledWith('c1');
    expect(el.textContent).toContain('Tienes');
    expect(el.querySelector('.domain')?.textContent).toContain('Planes de la app');
  });

  it('un prompt llena la caja, deja seleccionado lo que falta y no se envía hasta completarlo', async () => {
    const { fixture, service, el } = setup();
    document.body.appendChild(el);
    fixture.detectChanges();
    const chip = Array.from(el.querySelectorAll<HTMLButtonElement>('.prompt-chip'));
    chip.find((button) => button.textContent?.includes('Planes de una HU'))!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    const box = el.querySelector('textarea') as HTMLTextAreaElement;
    const selected = () => box.value.slice(box.selectionStart, box.selectionEnd);
    expect(selected()).toBe('[número de HU]');

    box.setSelectionRange(0, 0);
    (el.querySelector('.agent-send') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(service.ask).not.toHaveBeenCalled();
    expect(el.querySelector('.agent-missing')?.textContent).toContain('Completa [número de HU] antes de enviar.');
    expect(selected()).toBe('[número de HU]');

    box.value = box.value.replace('[número de HU]', '8104789');
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(el.querySelector('.agent-missing')).toBeNull();
    (el.querySelector('.agent-send') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(service.ask).toHaveBeenCalledTimes(1);
    el.remove();
  });

  it('el botón Conversaciones pliega la lista y elegir una conversación la cierra', async () => {
    const { fixture, el } = setup();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root = el.querySelector('.qa-agent')!;
    const toggle = el.querySelector('.list-toggle') as HTMLButtonElement;
    expect(root.classList).not.toContain('list-open');
    toggle.click();
    fixture.detectChanges();
    expect(root.classList).toContain('list-open');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    (el.querySelector('.open') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.classList).not.toContain('list-open');
  });

  it('avisa antes de recargar solo si hay algo en curso o por aprobar', () => {
    const { fixture } = setup();
    fixture.detectChanges();
    const page = fixture.componentInstance as unknown as { warnBeforeLeaving(event: BeforeUnloadEvent): void };
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      // Sin disparar el evento en window: Karma lo toma como una recarga y detiene la corrida.
      page.warnBeforeLeaving(event as BeforeUnloadEvent);
      return event.defaultPrevented;
    };
    expect(leave()).toBeFalse();
    const store = fixture.debugElement.injector.get(QaAgentStore);
    store.approval.set({ pause: { actions: [] } as never, question: 'x' });
    expect(leave()).toBeTrue();
  });

  it('con una tarjeta por aprobar oculta los prompts: ahí no se puede escribir', async () => {
    const { fixture, service, el } = setup();
    const pause = {
      threadId: 't1',
      actions: [{ id: 'a1', tool: 'add_comment', kind: 'write', title: 'Comentar', args: {}, details: [] }],
    } as unknown as QaAgentPause;
    service.ask.and.callFake(async function* (): AsyncGenerator<QaAgentStreamEvent> {
      yield { type: 'approval', pause };
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('app-agent-prompt-bar')).not.toBeNull();
    await fixture.debugElement.injector.get(QaAgentStore).send('Comenta el work item');
    fixture.detectChanges();
    expect(el.querySelector('app-action-approval-card')).not.toBeNull();
    expect(el.querySelector('app-agent-prompt-bar')).toBeNull();
  });
});
