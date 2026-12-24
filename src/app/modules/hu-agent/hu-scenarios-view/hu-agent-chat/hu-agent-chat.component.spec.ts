import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HuAgentRecord, HuAgentService, HuAgentStreamEvent } from '@core/ai/hu-agent.service';
import { HuAgentPromptsService } from '@core/ai/hu-agent-prompts.service';
import { scenariosSignature } from '@core/ai/hu-scenario-ops';
import { provideRouter } from '@angular/router';
import { AgentModelPickerComponent } from '@shared/components/agent-chat/agent-model-picker/agent-model-picker.component';
import { NEVER, Subject } from 'rxjs';
import { buildDetailedTestCases, buildHuData } from '../../../../../testing/fixtures/hu.fixture';
import { ApplyScenariosFn, HuAgentChatComponent } from './hu-agent-chat.component';

@Component({ selector: 'app-agent-model-picker', template: '', changeDetection: ChangeDetectionStrategy.OnPush })
class ModelPickerStubComponent {
  readonly disabled = input(false);
}

const record = (change: Partial<HuAgentRecord> = {}): HuAgentRecord => ({
  technicalContext: 'ctx',
  notes: [],
  history: [],
  codeSource: null,
  filesReviewed: [],
  contextUpdatedAt: null,
  ...change,
});

describe('HuAgentChatComponent', () => {
  let fixture: ComponentFixture<HuAgentChatComponent>;
  let component: HuAgentChatComponent;
  let agent: jasmine.SpyObj<HuAgentService>;
  let apply: jasmine.Spy<ApplyScenariosFn>;
  let answer: Subject<HuAgentStreamEvent>;
  const hu = buildHuData({ dbUuid: 'uuid-1' });
  const text = () => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

  const proposal = (change: object = {}) => ({
    role: 'assistant' as const,
    content: 'Propongo un cambio',
    at: '2026-01-01',
    proposal: {
      status: 'pending' as const,
      changes: [{ kind: 'update' as const, target: 'CP1', detail: 'título' }],
      cases: buildDetailedTestCases(),
      baseSignature: scenariosSignature(hu.detailedTestCases!),
      ...change,
    },
  });

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function open(saved: HuAgentRecord): Promise<void> {
    agent.load.and.resolveTo(saved);
    fixture = TestBed.createComponent(HuAgentChatComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('hu', hu);
    fixture.componentRef.setInput('applyScenarios', apply);
    fixture.detectChanges();
    component.toggle();
    await settle();
  }

  beforeEach(() => {
    answer = new Subject();
    apply = jasmine.createSpy<ApplyScenariosFn>().and.resolveTo(true);
    agent = jasmine.createSpyObj<HuAgentService>('HuAgentService', [
      'load',
      'ask',
      'applyAnswer',
      'saveConversation',
      'clearConversation',
    ]);
    agent.ask.and.returnValue(answer);
    agent.saveConversation.and.resolveTo();
    agent.applyAnswer.and.callFake((saved, question, result) => ({
      ...saved,
      history: [
        { role: 'user', content: question, at: '' },
        { role: 'assistant', content: result.answer, at: '' },
      ],
    }));
    TestBed.configureTestingModule({
      imports: [HuAgentChatComponent],
      providers: [
        provideRouter([]),
        { provide: HuAgentService, useValue: agent },
        { provide: HuAgentPromptsService, useValue: { prompts$: NEVER, load: () => Promise.resolve() } },
      ],
    }).overrideComponent(HuAgentChatComponent, {
      remove: { imports: [AgentModelPickerComponent] },
      add: { imports: [ModelPickerStubComponent] },
    });
  });

  it('carga la memoria de la HU en este plan una sola vez', async () => {
    await open(record({ notes: ['usa caché'] }));
    expect(agent.load).toHaveBeenCalledOnceWith(hu.id, `${hu.id}#uuid-1`);
    expect(text()).toContain('Contexto técnico del generador');
    expect(text()).toContain('1 hecho(s) aprendido(s)');
    component.toggle();
    component.toggle();
    await settle();
    expect(agent.load).toHaveBeenCalledTimes(1);
  });

  it('muestra el avance, guarda la respuesta y al detener conserva la pregunta', async () => {
    await open(record());
    component.chat.question.set(' ¿qué valida? ');
    await component.chat.ask(hu);
    answer.next({ type: 'plan', steps: ['Leer la HU'], needsCode: true });
    answer.next({ type: 'note', note: 'usa caché' });
    await settle();
    expect(text()).toContain('revisando el código');
    expect(text()).toContain('Aprendido: usa caché');
    answer.next({ type: 'done', result: { answer: 'Valida el saldo' } } as HuAgentStreamEvent);
    answer.complete();
    await settle();
    expect(text()).toContain('Valida el saldo');
    expect(agent.saveConversation).toHaveBeenCalledTimes(1);
    expect(component.chat.isRunning()).toBeFalse();

    agent.ask.and.returnValue(NEVER);
    component.chat.question.set('otra');
    await component.chat.ask(hu);
    component.chat.stop();
    expect(component.chat.question()).toBe('otra');
    expect(component.chat.isRunning()).toBeFalse();
  });

  it('aplica una propuesta y la marca como aplicada', async () => {
    await open(record({ history: [proposal()] }));
    await component.applyProposal(0);
    expect(apply).toHaveBeenCalledOnceWith(jasmine.any(Array), 'Agente: 1 cambio aplicado a la matriz');
    await settle();
    expect(text()).toContain('Aplicada');
  });

  it('pide confirmar si elimina escenarios y vence si la matriz cambió', async () => {
    await open(
      record({
        history: [
          proposal({ changes: [{ kind: 'delete', target: 'CP2', detail: '' }] }),
          proposal({ baseSignature: 'otra matriz' }),
        ],
      }),
    );
    await component.applyProposal(0);
    await settle();
    expect(text()).toContain('elimina 1 escenario(s)');
    expect(apply).not.toHaveBeenCalled();
    await component.applyProposal(1);
    await settle();
    expect(apply).not.toHaveBeenCalled();
    expect(text()).toContain('Vencida');
    expect(text()).toContain('La matriz cambió desde que el agente hizo la propuesta');
    await component.applyProposal(0, true);
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
