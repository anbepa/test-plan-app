import { TestBed } from '@angular/core/testing';
import type { QaPendingAction } from '@core/ai/qa-agent/qa-agent.models';
import { ActionApprovalCardComponent, type ApprovalChoice } from './action-approval-card.component';

const WRITE: QaPendingAction = {
  id: 'a1',
  tool: 'create_test_plan',
  kind: 'write',
  args: { name: 'Plan HU 1' },
  argsHash: 'h1',
  title: 'Crear Test Plan',
  details: [{ key: 'name', label: 'Nombre', value: 'Plan HU 1', editable: true }],
};

const DANGER: QaPendingAction = {
  id: 'a2',
  tool: 'run_pipeline',
  kind: 'danger',
  args: { id: 7 },
  argsHash: 'h2',
  title: 'Ejecutar pipeline',
  details: [{ key: 'id', label: 'Pipeline', value: '7', editable: false }],
};

function setup(actions: QaPendingAction[]) {
  const fixture = TestBed.createComponent(ActionApprovalCardComponent);
  fixture.componentRef.setInput('actions', actions);
  const emitted: ApprovalChoice[][] = [];
  fixture.componentInstance.decided.subscribe((c) => emitted.push(c));
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const primary = () => el.querySelector<HTMLButtonElement>('button.primary')!;
  return { fixture, el, emitted, primary };
}

describe('ActionApprovalCardComponent', () => {
  it('muestra cada acción con sus datos y aprueba todo por defecto', () => {
    const { el, emitted, primary } = setup([WRITE]);
    expect(el.querySelector('[role="alertdialog"]')).toBeTruthy();
    expect(el.textContent).toContain('Crear Test Plan');
    expect(el.textContent).toContain('Plan HU 1');
    primary().click();
    expect(emitted).toEqual([[{ id: 'a1', approved: true }]]);
  });

  it('rechazar todo emite todas las acciones rechazadas', () => {
    const { el, emitted } = setup([WRITE, DANGER]);
    el.querySelector<HTMLButtonElement>('button.secondary')!.click();
    expect(emitted).toEqual([
      [
        { id: 'a1', approved: false },
        { id: 'a2', approved: false },
      ],
    ]);
  });

  it('una acción peligrosa necesita la segunda confirmación', () => {
    const { fixture, el, emitted, primary } = setup([DANGER]);
    expect(primary().disabled).toBeTrue();
    primary().click();
    expect(emitted).toEqual([]);
    const confirm = el.querySelector<HTMLInputElement>('.confirm input')!;
    confirm.checked = true;
    confirm.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    primary().click();
    expect(emitted).toEqual([[{ id: 'a2', approved: true, confirmed: true }]]);
  });

  it('emite solo los campos editados', () => {
    const { fixture, el, emitted, primary } = setup([WRITE]);
    el.querySelector<HTMLButtonElement>('button.link')!.click();
    fixture.detectChanges();
    const input = el.querySelector<HTMLInputElement>('.value-input')!;
    input.value = '  Plan corregido ';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    primary().click();
    expect(emitted).toEqual([[{ id: 'a1', approved: true, edited: { name: 'Plan corregido' } }]]);
  });

  it('rechazar una acción con el radio la deja fuera', () => {
    const { fixture, el, emitted, primary } = setup([WRITE, DANGER]);
    const radios = el.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    radios[3].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(primary().disabled).toBeFalse();
    primary().click();
    expect(emitted).toEqual([
      [
        { id: 'a1', approved: true },
        { id: 'a2', approved: false },
      ],
    ]);
  });
});
