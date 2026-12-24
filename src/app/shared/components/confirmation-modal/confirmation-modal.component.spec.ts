import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { latestThoughts, thoughtPhases } from './ai-thoughts';
import { ConfirmationModalComponent } from './confirmation-modal.component';

describe('ConfirmationModalComponent', () => {
  let fixture: ComponentFixture<ConfirmationModalComponent>;
  let events: string[];

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => (host().textContent ?? '').replace(/\s+/g, ' ');

  function set(inputs: Record<string, unknown>): void {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }

  function click(id: string): void {
    host().querySelector<HTMLElement>(`[data-testid="confirm-${id}"]`)!.click();
    fixture.detectChanges();
  }

  beforeEach(() => {
    fixture = TestBed.createComponent(ConfirmationModalComponent);
    events = [];
    fixture.componentInstance.confirm.subscribe(() => events.push('confirm'));
    fixture.componentInstance.cancelled.subscribe(() => events.push('cancelled'));
    fixture.componentInstance.cancelProgress.subscribe(() => events.push('cancelProgress'));
  });

  it('confirma o cancela una sola vez y se cierra', () => {
    set({ isOpen: true, message: '¿Eliminar el plan?', confirmText: 'Eliminar' });
    expect(text()).toContain('¿Eliminar el plan?');
    click('btn-confirm');
    expect(host().querySelector('[role="dialog"]')).toBeNull();
    set({ isOpen: true });
    fixture.componentInstance.isOpen.set(true);
    fixture.detectChanges();
    click('btn-cancel');
    expect(events).toEqual(['confirm', 'cancelled']);
  });

  it('el avance escribe el razonamiento poco a poco y después muestra los casos', fakeAsync(() => {
    set({ isOpen: true, mode: 'progress', title: 'Generando', message: '7 · Saldo' });
    expect(text()).toContain('Preparando análisis…');
    expect(text()).toContain('Este proceso puede tardar unos segundos.');

    const reasoning = 'El campo saldo tiene una regla de negocio.\nEl usuario consulta su historia';
    set({ streamingReasoning: reasoning });
    tick(50);
    fixture.detectChanges();
    expect(text()).toContain('analizando criterios');
    expect(text()).toContain('El cam');
    expect(text()).not.toContain('El campo saldo');
    // Un texto nuevo no reinicia la escritura.
    for (let i = 0; i < 60; i++) {
      set({ streamingReasoning: `${reasoning} ${'.'.repeat(i)}` });
      tick(20);
    }
    fixture.detectChanges();
    expect(text()).toContain('El campo saldo tiene una regla de negocio');
    host().querySelector<HTMLElement>('.phase-header')!.click();
    fixture.detectChanges();
    expect(host().querySelectorAll('.phase-thoughts-list').length).toBe(1);

    set({ streamingContent: '{"testCases":[{"title":"Saldo activo"},{"title":"Saldo blo' });
    expect(text()).toContain('1 caso identificado…');
    set({
      streamingContent: '[{"title":"Saldo activo"},{"title":"Saldo activo"}]',
      isAcceptancePhase: true,
      acceptedScenarioIndices: [0],
    });
    expect(text()).toContain('1/2 escenarios aceptado');
    expect(host().querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('50');
    click('btn-cancel-progress');
    expect(events).toEqual(['cancelProgress']);
  }));

  it('sin permiso para cancelar no ofrece los botones', () => {
    set({ isOpen: true, mode: 'progress', allowCancelProgress: false });
    expect(host().querySelector('button')).toBeNull();
  });
});

describe('Pensamientos de la IA', () => {
  it('omite lo trivial y la descripción repetida, quita viñetas y traduce', () => {
    const reasoning = [
      'Debo revisar la HU',
      '- Regla 1: el saldo no puede ser negativo',
      'Como cliente quiero ver mi saldo',
      '2) the user must see the error',
    ].join('\n');
    expect(latestThoughts(reasoning, 'Como cliente quiero ver mi saldo')).toEqual([
      'el saldo no puede ser negativo',
      'el/la usuario debe see el/la error',
      'the user must see the error',
    ]);
    expect(latestThoughts('')).toEqual([]);
  });

  it('reparte las ideas por fase y muestra las opcionales solo si tienen', () => {
    const phases = thoughtPhases(['El campo es obligatorio', 'Dato de entrada vacío'], 200);
    expect(phases.map(({ id, done }) => [id, done])).toEqual([
      ['requisitos', true],
      ['reglas', false],
      ['datos', false],
    ]);
    expect(phases[0].thoughts).toEqual(['El campo es obligatorio']);
  });
});
