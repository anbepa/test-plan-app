import { ProviderToken } from '@angular/core';
import { ComponentFixture, TestBed, discardPeriodicTasks, fakeAsync, flush, tick } from '@angular/core/testing';
import { HUData } from '@domain/models/hu-data.model';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import { NEVER, Subject, of, throwError } from 'rxjs';
import {
  AI_STREAM_DONE,
  AI_STREAM_PARTIAL,
  CODE_CONTEXT_WITH_COVERAGE,
  buildGeneratedScenarios,
} from '../../../../testing/fixtures/ai-response.fixture';
import { IMPORTED_HU, buildDetailedTestCases } from '../../../../testing/fixtures/hu.fixture';
import { GITHUB_OK, GeneratorFakes, NORMALIZED } from '../testing/generator-fakes';
import { CaseGenerationStore } from './state/case-generation.store';
import { FlowStepsStore } from './state/flow-steps.store';
import { HuFormStore } from './state/hu-form.store';
import { TestCaseGeneratorComponent } from './test-case-generator.component';

describe('TestCaseGeneratorComponent', () => {
  let fixture: ComponentFixture<TestCaseGeneratorComponent>;
  let fakes: GeneratorFakes;
  let events: { generated: (HUData | null)[]; saved: HUData[]; cancelled: { huSaved: boolean }[]; cells: string[] };

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => (host().textContent ?? '').replace(/\s+/g, ' ');
  const store = <T>(token: ProviderToken<T>): T => fixture.debugElement.injector.get(token);
  const field = (name: string) => host().querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const isCollapsed = (id: string) => host().querySelector(`#flow-step-${id}`)!.classList.contains('is-collapsed');

  function button(label: string): HTMLButtonElement {
    const found = Array.from(host().querySelectorAll('button')).find((b) => b.textContent?.trim().includes(label));
    if (!found) throw new Error(`No hay botón "${label}"`);
    return found;
  }

  function settle(ms = 0): void {
    tick(ms);
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
  }

  function click(label: string): void {
    button(label).click();
    settle();
  }

  function type(name: string, value: string): void {
    field(name).value = value;
    field(name).dispatchEvent(new Event('input'));
    settle();
  }

  function open(inputs: Record<string, unknown> = {}): void {
    fixture = TestBed.createComponent(TestCaseGeneratorComponent);
    const component = fixture.componentInstance;
    events = { generated: [], saved: [], cancelled: [], cells: [] };
    component.huGenerated.subscribe((hu) => events.generated.push(hu));
    component.huSaved.subscribe((hu) => events.saved.push(hu));
    component.generationCancelled.subscribe((event) => events.cancelled.push(event));
    component.cellNameChanged.subscribe((cell) => events.cells.push(cell));
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    settle();
  }

  /** Importa la HU con el botón de la pantalla. */
  function importHu(id = String(IMPORTED_HU.id)): void {
    type('currentHuId', id);
    click('Importar');
  }

  function answer(): void {
    fakes.stream.next(AI_STREAM_DONE);
    fakes.stream.complete();
    settle(5000);
  }

  /** Importa la HU, genera y deja la previsualización a la vista. */
  function generate(): void {
    importHu();
    click('Generar casos de prueba');
    answer();
  }

  function close(): void {
    fixture.destroy();
    flush();
    discardPeriodicTasks();
  }

  beforeEach(() => {
    fakes = new GeneratorFakes();
    spyOn(console, 'error');
    spyOn(console, 'warn');
    TestBed.configureTestingModule({ imports: [TestCaseGeneratorComponent], providers: fakes.providers });
  });

  describe('formulario por pasos (solo criterios)', () => {
    it('arranca vacío, con los pasos y lo que falta para generar', fakeAsync(() => {
      open({ initialSprint: 'Sprint 10', initialCellName: 'PAGOS' });
      expect(text()).toContain('Generar casos de prueba');
      expect(Array.from(host().querySelectorAll('h3')).map((h) => h.textContent)).toEqual([
        'Historia de usuario',
        'Criterios',
      ]);
      const missing = host().querySelector('.flow-actionbar-full')!.textContent!.replace(/\s+/g, ' ');
      expect(missing).toContain('ID de la HU , título , descripción , criterios de aceptación');
      expect(text()).toContain('Faltan 4 datos');
      expect([field('cellName').value, field('currentSprint').value]).toEqual(['PAGOS', 'Sprint 10']);
      expect(button('Generar casos de prueba').disabled).toBeTrue();
      close();
    }));

    it('importa la HU desde Azure, reconoce la célula y resume los pasos', fakeAsync(() => {
      open();
      importHu();
      expect(fakes.azure.importUserStory).toHaveBeenCalledOnceWith(IMPORTED_HU.id);
      expect(fakes.toast.success).toHaveBeenCalledWith('HU 7632264 importada correctamente desde Azure DevOps.');
      expect(events.cells).toEqual(['BRAINSTORM']);
      expect(isCollapsed('hu')).toBeTrue();
      expect(text()).toContain('7632264 · Consultar saldo de la cuenta · BRAINSTORM · Sprint 249');
      expect(text()).toContain('✓ Listos');
      expect(button('Generar casos de prueba').disabled).toBeFalse();
      click('Editar');
      expect(isCollapsed('hu')).toBeFalse();
      click('Contraer');
      expect(isCollapsed('hu')).toBeTrue();
      close();
    }));

    it('valida el ID, avisa si la célula no coincide y explica los errores del PAT sin borrar lo escrito', fakeAsync(() => {
      open();
      importHu('abc');
      expect(text()).toContain('Ingresa un ID de HU válido (número entero positivo).');
      expect(fakes.azure.importUserStory).not.toHaveBeenCalled();
      fakes.azure.importUserStory.and.returnValue(of({ ...IMPORTED_HU, nodeName: 'OTRA' }));
      importHu();
      expect(text()).toContain('No se encontró coincidencia para "OTRA"');
      type('currentHuTitle', 'Dato manual');
      fakes.azure.importUserStory.and.returnValue(throwError(() => ({ error: { message: 'El PAT venció' } })));
      click('Importar');
      expect(fakes.toast.error).toHaveBeenCalledWith('El PAT venció');
      expect(text()).toContain('Actualizar el PAT en Configuración');
      expect(field('currentHuTitle').value).toBe('Dato manual');
      fakes.azure.importUserStory.and.returnValue(throwError(() => null));
      click('Importar');
      expect(text()).toContain('No fue posible importar la HU desde Azure DevOps.');
      close();
    }));

    it('si la célula elegida desaparece de la configuración, se limpia', fakeAsync(() => {
      open({ initialCellName: 'PAGOS' });
      fakes.cells$.next(['BRAINSTORM']);
      settle();
      expect(field('cellName').value).toBe('');
      fakes.cells$.next([]);
      expect(store(HuFormStore).cellOptions()).toEqual(CellsConfigService.DEFAULT_CELLS);
      close();
    }));
  });

  describe('generación', () => {
    it('envía la HU, muestra el avance y al terminar la previsualización', fakeAsync(() => {
      open();
      importHu();
      click('Generar casos de prueba');
      expect(fakes.ai.generateTestCasesSmartStream).toHaveBeenCalledOnceWith(
        IMPORTED_HU.description,
        IMPORTED_HU.acceptanceCriteria,
        'Automática',
        '',
        '',
        'criteria',
      );
      expect(text()).toContain('Generando con DeepSeek');
      fakes.stream.next(AI_STREAM_PARTIAL);
      expect(store(CaseGenerationStore).reasoning()).toBe('Analizando criterios…');
      fakes.stream.next(AI_STREAM_DONE);
      fakes.stream.complete();
      settle();
      expect(text()).toContain('Escenarios identificados');
      settle(5000);
      expect(text()).toContain('Previsualización de Casos');
      expect(text()).toContain('Consulta de saldo de cuentas activas y bloqueadas.');
      expect(text()).toContain('Casos de Prueba Generados (2)');
      expect(text()).toContain('7632264_CP2');
      close();
    }));

    it('cancelar corta el stream y vuelve al formulario', fakeAsync(() => {
      open({ accumulatedHUsCount: 1 });
      importHu();
      click('Generar casos de prueba');
      click('Cancelar generación');
      expect(fakes.stream.observed).toBeFalse();
      expect(text()).not.toContain('Generando con DeepSeek');
      // Confirmar las guardadas no incluye la HU cancelada, que no tiene casos.
      click('Confirmar y añadir al plan');
      expect(events.generated).toEqual([null]);
      close();
    }));

    it('respuesta incompleta: muestra el error en vez de casos', fakeAsync(() => {
      fakes.scenarios.buildGenerated.and.returnValue(null);
      open();
      generate();
      expect(text()).toContain('La respuesta de la IA llegó incompleta o con formato inválido.');
      expect(text()).not.toContain('7632264_CP1');
      click('Descartar y volver');
      expect(events.cancelled).toEqual([{ huSaved: false }]);
      close();
    }));

    it('si el stream falla, explica la causa en el formulario', fakeAsync(() => {
      open();
      importHu();
      click('Generar casos de prueba');
      fakes.stream.error({ userMessage: 'La cuenta de DeepSeek no tiene saldo.' });
      settle();
      expect(text()).toContain('No se pudieron generar los casos. La cuenta de DeepSeek no tiene saldo.');
      expect(button('Generar casos de prueba').disabled).toBeFalse();
      close();
    }));
  });

  describe('previsualización', () => {
    it('"Guardar HU" la entrega al padre sin datos de pantalla y reinicia', fakeAsync(() => {
      const [first, second] = buildDetailedTestCases();
      // Un título que empieza por "Error" es un caso válido.
      const cases = [
        { ...first, title: 'Error al consultar' },
        { ...second, steps: [], preconditions: ' ' },
      ];
      fakes.scenarios.buildGenerated.and.returnValue(buildGeneratedScenarios({ cases }));
      open();
      generate();
      click('Guardar HU');
      const [saved] = events.saved;
      const savedCases = saved.detailedTestCases ?? [];
      expect(saved.id).toBe('7632264');
      expect(savedCases.map((tc) => 'isExpanded' in tc)).toEqual([false, false]);
      expect(savedCases[1].steps).toEqual([{ numero_paso: 1, accion: 'Pasos no definidos.' }]);
      expect(savedCases[1].preconditions).toBe('N/A');
      expect(saved.generatedTestCaseTitles).toContain('Error al consultar');
      expect(['currentHuId', 'currentSprint', 'cellName'].map((name) => field(name).value)).toEqual([
        '',
        'Sprint 249',
        'BRAINSTORM',
      ]);
      close();
    }));

    it('"Confirmar y Añadir al Plan" emite la HU y muestra el envío', fakeAsync(() => {
      open();
      generate();
      click('Confirmar y Añadir al Plan');
      expect(events.generated.map((hu) => hu?.id)).toEqual(['7632264']);
      expect(text()).toContain('Enviando al plan de pruebas...');
      settle(600);
      expect(field('currentHuId').value).toBe('');
      close();
    }));

    it('descartar pregunta si se guarda la HU', fakeAsync(() => {
      open();
      generate();
      click('Descartar y volver');
      expect(text()).toContain('¿Deseas guardar la HU "Consultar saldo de la cuenta" antes de cancelar?');
      const dialog = host().querySelector('[role="dialog"], .modal-content, app-confirmation-modal')!;
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent!.includes('Guardar HU'))!
        .click();
      settle();
      expect([events.saved.length, events.cancelled]).toEqual([1, [{ huSaved: true }]]);
      close();
    }));

    it('un formulario vaciado no muestra los errores del anterior', fakeAsync(() => {
      open({ accumulatedHUsCount: 1 });
      field('currentHuTitle').dispatchEvent(new Event('blur'));
      settle();
      expect(text()).toContain('Título de la HU es requerido.');
      importHu();
      click('Confirmar y añadir al plan');
      settle(600);
      expect(text()).not.toContain('Título de la HU es requerido.');
      const names = ['currentHuId', 'currentHuTitle', 'currentDescription', 'currentAcceptanceCriteria'];
      expect(names.map((name) => field(name).value)).toEqual(['', '', '', '']);
      expect(store(HuFormStore).source()).toBe('criteria');
      close();
    }));
  });

  describe('edición de los casos', () => {
    const editor = () => host().querySelector('app-test-case-editor')!;
    const cases = () => store(CaseGenerationStore).hu()!.detailedTestCases;

    function openEditor(): void {
      open();
      generate();
      store(CaseGenerationStore).startEditing();
      settle();
      expect(text()).toContain('Editando/Refinando Casos');
    }

    function edit(selector: string, value: string): void {
      const input = editor().querySelector<HTMLTextAreaElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      settle();
    }

    function confirmDeletion(): void {
      const confirm = Array.from(editor().querySelectorAll('button')).find((b) => b.textContent!.trim() === 'Eliminar');
      confirm!.click();
      settle();
    }

    it('refina con IA los casos actuales y conserva cuáles estaban abiertos', fakeAsync(() => {
      openEditor();
      edit('.step-item textarea', ' ');
      edit('#userRefinementContext', 'más negativos');
      editor().querySelectorAll<HTMLElement>('.mini-card-header')[1].click();
      settle();
      expect(cases().map((tc) => tc.isExpanded)).toEqual([false, true]);
      fakes.stream = new Subject();
      click('Refinar con IA');
      const [, sent, technique, context] = fakes.ai.refineTestCasesDirectStream.calls.mostRecent().args;
      expect(sent[0].steps[0].accion).toBe('Acción no definida por el usuario.');
      expect([technique, context]).toEqual(['Automática', 'más negativos']);
      expect(text()).toContain('Refinando con DeepSeek');
      const [first, second] = buildDetailedTestCases();
      fakes.scenarios.buildRefined.and.returnValue([first, { ...first, title: 'Nuevo' }, second]);
      answer();
      expect(cases().map((tc) => tc.isExpanded)).toEqual([true, false, true]);
      store(CaseGenerationStore).stopEditing();
      settle();
      expect(text()).toContain('Casos de Prueba Generados (3)');
      close();
    }));

    it('si el refinamiento falla conserva los casos', fakeAsync(() => {
      openEditor();
      fakes.stream = new Subject();
      click('Refinar con IA');
      fakes.stream.error({ userMessage: 'La cuenta de DeepSeek no tiene saldo.' });
      settle();
      expect(text()).toContain('No se pudieron refinar los casos.');
      expect(cases().length).toBe(2);
      close();
    }));

    it('los pasos se agregan, eliminan y reordenan con numeración continua', fakeAsync(() => {
      openEditor();
      const actions = () => cases()[0].steps.map((s) => `${s.numero_paso} ${s.accion}`);
      const steps = () => editor().querySelectorAll('.step-item');
      click('Añadir paso');
      tick();
      edit('.step-item:last-child textarea', 'Confirmar');
      steps()[2].dispatchEvent(new DragEvent('dragstart'));
      steps()[0].dispatchEvent(new DragEvent('drop'));
      settle();
      expect(actions()).toEqual(['1 Confirmar', '2 Ingresar a la consulta de saldo', '3 Seleccionar la cuenta']);
      steps()[1].querySelector<HTMLElement>('.btn-delete-step')!.click();
      settle();
      confirmDeletion();
      expect(actions()).toEqual(['1 Confirmar', '2 Seleccionar la cuenta']);
      close();
    }));

    it('los casos se agregan al final y se eliminan uno a uno o todos', fakeAsync(() => {
      openEditor();
      click('Agregar nuevo caso');
      expect(cases().map((tc) => tc.isExpanded)).toEqual([false, false, true]);
      editor().querySelector<HTMLElement>('.btn-delete-mini')!.click();
      settle();
      confirmDeletion();
      expect(cases().map((tc) => tc.title)).toEqual(['Consultar saldo con cuenta bloqueada', 'Nuevo Caso de Prueba']);
      click('Eliminar todos');
      confirmDeletion();
      expect(text()).toContain('No hay casos de prueba aún');
      close();
    }));
  });

  describe('criterios + código', () => {
    beforeEach(() => fakes.repos.getGithubConnection.and.returnValue(of(GITHUB_OK)));

    it('con GitHub conectado agrega los pasos de código y explora solo la HU importada', fakeAsync(() => {
      open();
      const flow = store(FlowStepsStore);
      expect(flow.steps().map((s) => s.id)).toEqual(['hu', 'criteria', 'code', 'context']);
      importHu();
      expect(fakes.normalizer.normalize).toHaveBeenCalledOnceWith(
        IMPORTED_HU.description,
        IMPORTED_HU.acceptanceCriteria,
      );
      expect(flow.step('code').summary).toBe('1 repo(s) · 1 archivos');
      expect(text()).toContain('saldo-service');
      expect(text()).toContain('PR 12');
      settle(900);
      expect(fakes.agent.explore.calls.mostRecent().args[0]).toEqual(
        jasmine.objectContaining({
          workItemId: 7632264,
          excludedGroups: [],
          target: null,
          mode: 'criteria-code',
          acceptanceCriteria: NORMALIZED,
        }),
      );
      expect(fakes.huAgent.saveTechnicalContext.calls.mostRecent().args[0]).toBe('7632264');
      expect(flow.step('context').summary).toBe('3 criterios evaluados');
      expect(text()).toContain('3 criterios · 1 repo(s) · 1 archivos · contexto técnico listo');
      close();
    }));

    it('la tabla de cobertura se filtra y corregir un estado cambia lo que se envía', fakeAsync(() => {
      open();
      importHu();
      settle(900);
      const rows = () => Array.from(host().querySelectorAll('.coverage-table .md-id')).map((td) => td.textContent);
      const chips = Array.from(host().querySelectorAll('.code-coverage-chip')).map((chip) => chip.textContent!.trim());
      expect(chips).toEqual(['Implementados: 1', 'Parciales: 1', 'Sin evidencia: 1']);
      click('Parciales: 1');
      expect(rows()).toEqual(['CA-02']);
      click('Ver todos');
      expect(rows().length).toBe(3);
      const status = host().querySelectorAll<HTMLSelectElement>('.coverage-status-select')[2];
      status.value = 'DIFERENTE';
      status.dispatchEvent(new Event('change'));
      settle();
      click('Generar casos de prueba');
      const args = fakes.ai.generateTestCasesSmartStream.calls.mostRecent().args;
      expect(args[1]).toBe(NORMALIZED);
      expect(args[4]).toBe(CODE_CONTEXT_WITH_COVERAGE.replace('SIN EVIDENCIA', 'DIFERENTE'));
      expect(args[5]).toBe('criteria-code');
      close();
    }));

    it('generar sin contexto explora primero y continúa solo', fakeAsync(() => {
      open();
      importHu();
      click('Explorar código y generar casos');
      expect(fakes.agent.explore).toHaveBeenCalledTimes(1);
      expect(fakes.ai.generateTestCasesSmartStream).toHaveBeenCalledTimes(1);
      close();
    }));

    it('pide los escenarios que faltan cuando un CA queda sin cubrir', fakeAsync(() => {
      const [first, second] = buildDetailedTestCases();
      fakes.scenarios.buildGenerated.and.returnValue(
        buildGeneratedScenarios({ cases: [first], coverageGap: ['CA-02'] }),
      );
      fakes.scenarios.repairCoverage.and.resolveTo({ cases: [first, second], coverageGap: ['CA-03'] });
      open();
      importHu();
      settle(900);
      click('Generar casos de prueba');
      answer();
      expect(fakes.scenarios.repairCoverage.calls.mostRecent().args[2]).toEqual(['CA-02']);
      expect(text()).toContain('Casos de Prueba Generados (2)');
      expect(text()).toContain('1 criterio sin escenario: CA-03. Revísalo antes de añadir la HU al plan.');
      close();
    }));

    it('cambiar criterios o repositorios marca o descarta el contexto y lo explica', fakeAsync(() => {
      open();
      importHu();
      settle(900);
      type('currentDescription', 'Otra descripción');
      expect(store(FlowStepsStore).step('context').status).toBe('stale');
      expect(text()).toContain('Los criterios o la descripción cambiaron después de explorar.');
      host().querySelector<HTMLElement>('[data-testid="generator-check-change-group"]')!.click();
      settle();
      expect(text()).not.toContain('Cobertura de criterios en el código');
      expect(text()).toContain('Se descartó el contexto técnico porque cambiaste los repositorios a analizar.');
      expect(text()).toContain('Marca al menos un repositorio para analizar.');
      close();
    }));

    it('se puede analizar otra rama en vez de los cambios de la HU y volver a ellos', fakeAsync(() => {
      open();
      importHu();
      settle(900);
      click('Usar solo otra rama');
      settle(900);
      const [{ target, workItemId }] = fakes.agent.explore.calls.mostRecent().args;
      expect([target?.branch, target?.baseBranch, workItemId]).toEqual(['develop', '', undefined]);
      click('Volver a los cambios de la HU');
      expect(host().querySelector('[data-testid="generator-check-change-group"]')).not.toBeNull();
      close();
    }));

    it('sin PRs preselecciona la rama con el ID de la HU y la analiza', fakeAsync(() => {
      fakes.repos.getWorkItemChanges.and.returnValue(of({ workItemId: IMPORTED_HU.id, groups: [] }));
      fakes.repos.getLinkedBranches.and.returnValue(
        of([{ projectId: 'org', repositoryId: 'repo-saldo', branch: 'feature/x' }]),
      );
      open();
      importHu();
      expect(text()).toContain('Rama con el ID de la HU en GitHub preseleccionada: "feature/x".');
      settle(900);
      expect(fakes.agent.explore.calls.mostRecent().args[0].target).toEqual(
        jasmine.objectContaining({ repositoryName: 'saldo-service', branch: 'feature/x', baseBranch: 'develop' }),
      );
      close();
    }));

    it('la exploración se puede cancelar y su error se muestra', fakeAsync(() => {
      fakes.agent.explore.and.returnValue(NEVER);
      open();
      importHu();
      settle(900);
      expect(button('Explorando código…').disabled).toBeTrue();
      click('Cancelar exploración');
      expect(button('Explorar código y generar casos').disabled).toBeFalse();
      settle(900);
      expect(fakes.agent.explore).toHaveBeenCalledTimes(1);
      fakes.agent.explore.and.returnValue(throwError(() => ({ error: { message: 'GitHub no responde' } })));
      click('Explorar código y generar casos');
      expect(fakes.toast.error).toHaveBeenCalledWith('GitHub no responde');
      expect(button('Reintentar exploración').disabled).toBeFalse();
      close();
    }));

    it('el límite de GitHub se avisa sin decir que la HU no tiene código', fakeAsync(() => {
      fakes.repos.getWorkItemChanges.and.returnValue(throwError(() => ({ status: 429, error: { message: 'Límite' } })));
      open();
      importHu();
      expect(text()).toContain('Límite');
      expect(fakes.repos.getLinkedBranches).not.toHaveBeenCalled();
      close();
    }));
  });
});
