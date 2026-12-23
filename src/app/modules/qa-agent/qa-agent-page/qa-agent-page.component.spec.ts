import { QA_AGENT_TEXTS } from '../qa-agent.texts';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import type { QaAgentStreamEvent } from '@core/ai/qa-agent/qa-agent.models';
import { QaAgentPageComponent } from './qa-agent-page.component';

describe('QaAgentPageComponent', () => {
  function setup() {
    const service = {
      attachments: signal([]),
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
      async *ask(): AsyncGenerator<QaAgentStreamEvent> {
        /* sin eventos */
      },
    };
    TestBed.configureTestingModule({
      imports: [QaAgentPageComponent],
      providers: [{ provide: QaAgentService, useValue: service }],
    });
    const fixture = TestBed.createComponent(QaAgentPageComponent);
    return { fixture, service, el: fixture.nativeElement as HTMLElement };
  }

  it('carga la lista, muestra los ejemplos y abre una conversación', async () => {
    const { fixture, service, el } = setup();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.listConversations).toHaveBeenCalled();
    expect(el.querySelector('h1')?.textContent).toContain('Agente de QA');
    expect(el.querySelectorAll('.example').length).toBe(QA_AGENT_TEXTS.examples.length);

    (el.querySelector('.open') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.openConversation).toHaveBeenCalledWith('c1');
    expect(el.textContent).toContain('Tienes');
    expect(el.querySelector('.domain')?.textContent).toContain('Planes de la app');
  });

  it('un ejemplo llena la caja de texto', async () => {
    const { fixture, el } = setup();
    fixture.detectChanges();
    (el.querySelector('.example') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((el.querySelector('textarea') as HTMLTextAreaElement).value).toContain('8104789');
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

  it('el interruptor Profundo cambia de estado', () => {
    localStorage.removeItem('qa-agent-deep');
    const { fixture, el } = setup();
    fixture.detectChanges();
    const toggle = el.querySelector('.deep-toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    localStorage.removeItem('qa-agent-deep');
  });
});
