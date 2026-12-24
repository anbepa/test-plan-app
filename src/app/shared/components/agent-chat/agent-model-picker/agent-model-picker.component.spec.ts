import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CopilotModelService } from '@core/ai/copilot-model.service';
import { AgentModelPickerComponent } from './agent-model-picker.component';

describe('AgentModelPickerComponent', () => {
  const copilot = {
    active: signal(true),
    loaded: signal(true),
    saving: signal(false),
    error: signal(''),
    selectedId: signal('rapido'),
    selected: signal<unknown>({ id: 'rapido' }),
    isAutomatic: signal(false),
    automatic: signal({ id: 'auto', displayName: 'Automático' }),
    groups: signal([{ label: 'Rápidos', models: [{ id: 'rapido', displayName: 'Rápido' }] }]),
    effortOptions: signal([
      { level: 'low', label: 'Bajo' },
      { level: 'max', label: 'Máximo' },
    ]),
    effort: signal('low'),
    load: jasmine.createSpy('load'),
    chooseModel: jasmine.createSpy('chooseModel'),
    chooseEffort: jasmine.createSpy('chooseEffort'),
  };

  async function setup(state: () => void = () => undefined) {
    Object.assign(copilot, {
      active: signal(true),
      loaded: signal(true),
      error: signal(''),
      selectedId: signal('rapido'),
      selected: signal<unknown>({ id: 'rapido' }),
      isAutomatic: signal(false),
      effort: signal('low'),
    });
    for (const spy of [copilot.load, copilot.chooseModel, copilot.chooseEffort]) spy.calls.reset();
    state();
    TestBed.configureTestingModule({
      imports: [AgentModelPickerComponent],
      providers: [{ provide: CopilotModelService, useValue: copilot }],
    });
    const fixture = TestBed.createComponent(AgentModelPickerComponent);
    const el = fixture.nativeElement as HTMLElement;
    const refresh = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await refresh();
    const find = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
    return { fixture, el, refresh, find };
  }

  it('muestra lo elegido y guarda al cambiar modelo o esfuerzo', async () => {
    const { find } = await setup();
    const model = find<HTMLSelectElement>('chat-select-model')!;
    const effort = find<HTMLSelectElement>('chat-select-effort')!;
    expect([model.value, effort.value]).toEqual(['rapido', 'low']);
    expect(copilot.load).toHaveBeenCalledTimes(1);
    model.value = 'auto';
    model.dispatchEvent(new Event('change'));
    expect(copilot.chooseModel).toHaveBeenCalledOnceWith('auto');
    effort.value = 'max';
    effort.dispatchEvent(new Event('change'));
    expect(copilot.chooseEffort).toHaveBeenCalledOnceWith('max');
  });

  it('con otro proveedor no aparece ni consulta', async () => {
    const { el } = await setup(() => copilot.active.set(false));
    expect(el.querySelector('.model-picker')).toBeNull();
    expect(copilot.load).not.toHaveBeenCalled();
  });

  it('no deja cambiar mientras responde', async () => {
    const { fixture, refresh, find } = await setup();
    fixture.componentRef.setInput('disabled', true);
    await refresh();
    expect(find<HTMLSelectElement>('chat-select-model')!.disabled).toBeTrue();
    expect(find<HTMLSelectElement>('chat-select-effort')!.disabled).toBeTrue();
  });

  it('avisa que «Máximo» puede no responder', async () => {
    const { find, refresh } = await setup();
    expect(find('chat-hint-max-effort')).toBeNull();
    copilot.effort.set('max');
    await refresh();
    expect(find('chat-hint-max-effort')?.textContent).toContain('varios minutos');
  });

  it('muestra el modelo guardado aunque la lista ya no lo traiga', async () => {
    const { find } = await setup(() => {
      copilot.selected.set(undefined);
      copilot.selectedId.set('retirado');
    });
    const model = find<HTMLSelectElement>('chat-select-model')!;
    expect(model.selectedOptions[0].textContent).toContain('retirado');
  });

  it('si la lista falla lo dice y deja reintentar', async () => {
    const { el, find } = await setup(() => {
      copilot.loaded.set(false);
      copilot.error.set('Sin red.');
    });
    expect(el.textContent).toContain('Sin red.');
    find('chat-btn-retry-models')!.click();
    expect(copilot.load).toHaveBeenCalledTimes(2);
  });
});
