import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AgentChatComponent } from './agent-chat.component';
import { AgentInputComponent } from './agent-input/agent-input.component';
import { AgentMessageComponent } from './agent-message/agent-message.component';
import { AgentChatRun, AgentChatTurn, agentStatsLabel } from './agent-chat.models';

@Component({
  imports: [AgentChatComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-agent-chat [turns]="turns()" [run]="run()" [errors]="[error()]" [loadingText]="loading()">
      <p agentChatEmpty class="empty">Vacío</p>
      <ng-template #turnExtra let-turn let-index="index">
        <span class="extra">extra {{ index }}</span>
      </ng-template>
    </app-agent-chat>
  `,
})
class HostComponent {
  turns = signal<AgentChatTurn[]>([]);
  run = signal<AgentChatRun | null>(null);
  error = signal<string | null>(null);
  loading = signal<string | null>(null);
  chat = viewChild.required(AgentChatComponent);
}

describe('AgentChatComponent (compartido)', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  const el = () => fixture.nativeElement as HTMLElement;

  beforeEach(() => {
    fixture = TestBed.configureTestingModule({ imports: [HostComponent] }).createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('muestra el estado vacío proyectado si no hay turnos ni respuesta en curso', () => {
    expect(el().querySelector('.empty')?.textContent).toContain('Vacío');
    host.loading.set('Cargando…');
    fixture.detectChanges();
    expect(el().querySelector('.empty')).toBeNull();
    expect(el().textContent).toContain('Cargando…');
  });

  it('dibuja los turnos con markdown y la plantilla extra solo en las respuestas', () => {
    host.turns.set([
      { role: 'user', content: '¿Qué valida **CP1**?' },
      { role: 'assistant', content: 'Valida el **login**', sources: ['repo:a.ts'], plan: ['leer'] },
    ]);
    fixture.detectChanges();
    const bubbles = el().querySelectorAll('.bubble');
    expect(bubbles.length).toBe(2);
    expect(bubbles[0].textContent).toContain('**CP1**');
    expect(bubbles[1].querySelector('strong')?.textContent).toBe('login');
    expect(el().querySelectorAll('.extra').length).toBe(1);
    expect(el().querySelector('.extra')?.textContent).toContain('extra 1');
    expect(el().querySelector('.msg-sources')?.textContent).toContain('repo:a.ts');
    expect(el().querySelector('.empty')).toBeNull();
  });

  it('muestra la respuesta en curso con actividad, avisos y borrador en región viva', () => {
    host.run.set({
      question: 'Hola',
      plan: ['paso 1'],
      planNote: 'revisando el código',
      activity: ['Leyendo', 'Pensando'],
      notes: [{ text: 'Aprendido: x' }, { text: 'Propuesta', highlight: true }],
      draftHtml: '<p>Borrador</p>',
    });
    fixture.detectChanges();
    expect(el().querySelector('.msg-user .bubble')?.textContent).toContain('Hola');
    expect(el().querySelector('.run-label')?.textContent).toContain('revisando el código');
    expect(el().querySelector('.run-activity li.is-current')?.textContent).toContain('Pensando');
    expect(el().querySelector('.run-highlight')?.textContent).toContain('Propuesta');
    const draft = el().querySelector('[aria-live="polite"]');
    expect(draft?.textContent).toContain('Borrador');
  });

  it('muestra los errores con role=alert', () => {
    host.error.set('Falló');
    fixture.detectChanges();
    expect(el().querySelector('[role="alert"]')?.textContent).toContain('Falló');
  });
});

describe('AgentMessageComponent', () => {
  it('muestra la línea de estadísticas', () => {
    const fixture = TestBed.configureTestingModule({ imports: [AgentMessageComponent] }).createComponent(
      AgentMessageComponent,
    );
    fixture.componentRef.setInput('content', 'Hola');
    fixture.componentRef.setInput('stats', {
      llmCalls: 2,
      toolCalls: 1,
      promptTokens: 1000,
      completionTokens: 500,
      durationMs: 3200,
      deep: true,
    });
    fixture.detectChanges();
    const meta = (fixture.nativeElement as HTMLElement).querySelector('.msg-meta')?.textContent || '';
    expect(meta).toContain('Con razonamiento');
    expect(meta).toContain('2 llamadas');
    expect(meta).toContain('1 consulta');
  });
});

describe('agentStatsLabel', () => {
  it('arma el texto igual que el chat de la HU', () => {
    expect(agentStatsLabel(undefined)).toBe('');
    const label = agentStatsLabel({
      llmCalls: 1,
      toolCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      durationMs: 0,
    });
    expect(label).toBe('1 llamada · 1 s');
    const stats = { llmCalls: 2, promptTokens: 0, completionTokens: 0, durationMs: 0 };
    expect(agentStatsLabel({ ...stats, toolCalls: 3 })).toContain('3 consultas');
    expect(agentStatsLabel({ ...stats, toolCalls: 1 })).not.toContain('código');
    expect(agentStatsLabel({ ...stats, toolCalls: 0, effort: 'xhigh' })).toBe('Esfuerzo muy alto · 2 llamadas · 1 s');
    // Con «Automático» el esfuerzo no se elige: solo se dice el modelo.
    expect(agentStatsLabel({ ...stats, toolCalls: 0, autoModel: 'liviano', effort: 'medium' })).toBe(
      'Automático: liviano · 2 llamadas · 1 s',
    );
  });
});

describe('AgentInputComponent', () => {
  let fixture: ComponentFixture<AgentInputComponent>;
  let comp: AgentInputComponent;
  const key = (k: string, shift = false) => new KeyboardEvent('keydown', { key: k, shiftKey: shift });

  beforeEach(() => {
    fixture = TestBed.configureTestingModule({ imports: [AgentInputComponent] }).createComponent(AgentInputComponent);
    comp = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('Enter envía, Shift+Enter no', () => {
    const sent = jasmine.createSpy('sent');
    comp.submitted.subscribe(sent);
    comp.onKeydown(key('Enter', true));
    expect(sent).not.toHaveBeenCalled();
    comp.onKeydown(key('Enter'));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('en un celular Enter hace salto de línea: se envía con el botón', () => {
    spyOn(window, 'matchMedia').and.returnValue({ matches: true } as MediaQueryList);
    const touch = TestBed.createComponent(AgentInputComponent).componentInstance;
    const sent = jasmine.createSpy('sent');
    touch.submitted.subscribe(sent);
    const enter = key('Enter');
    spyOn(enter, 'preventDefault');
    touch.onKeydown(enter);
    expect(sent).not.toHaveBeenCalled();
    expect(enter.preventDefault).not.toHaveBeenCalled();
  });

  it('Esc detiene solo mientras corre, y Enter no envía mientras corre', () => {
    const stopped = jasmine.createSpy('stopped');
    const sent = jasmine.createSpy('sent');
    comp.stopped.subscribe(stopped);
    comp.submitted.subscribe(sent);
    comp.onKeydown(key('Escape'));
    expect(stopped).not.toHaveBeenCalled();
    fixture.componentRef.setInput('running', true);
    fixture.detectChanges();
    comp.onKeydown(key('Escape'));
    comp.onKeydown(key('Enter'));
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(sent).not.toHaveBeenCalled();
    expect((fixture.nativeElement as HTMLElement).querySelector('.is-stop')).not.toBeNull();
  });

  it('el botón Enviar se habilita con texto', () => {
    const button = () => (fixture.nativeElement as HTMLElement).querySelector('.agent-send') as HTMLButtonElement;
    expect(button().disabled).toBeTrue();
    comp.value.set('hola');
    fixture.detectChanges();
    expect(button().disabled).toBeFalse();
  });
});
