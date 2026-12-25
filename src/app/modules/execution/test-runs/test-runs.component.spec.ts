import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { ToastService } from '@core/services/toast.service';
import { longTimeAgo, runPageNumbers } from '../runs/run.utils';
import { TestRunsComponent } from './test-runs.component';
import { FakePorts, createFakePorts, provideFakePorts } from '../../../../testing/fake-ports';
import {
  ExecutionStorageSpy,
  buildExecution,
  buildHu,
  buildTestCase,
  createExecutionStorageSpy,
  summariesOf,
} from '../../../../testing/fixtures/execution.fixture';
import { FAKE_USER_ID } from '../../../../testing/fixtures/session.fixture';
import { buildTestRunRecord } from '../../../../testing/fixtures/test-run.fixture';

const CONTEXT_KEY = 'test_runs_context';

describe('TestRunsComponent (caracterización)', () => {
  let fixture: ComponentFixture<TestRunsComponent>;
  let component: TestRunsComponent;
  let ports: FakePorts;
  let storage: ExecutionStorageSpy;
  let toast: jasmine.SpyObj<ToastService>;
  let navigate: jasmine.Spy;

  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

  function button(label: string): HTMLButtonElement {
    const found = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
      b.textContent?.trim().includes(label),
    );
    if (!found) throw new Error(`No hay botón "${label}"`);
    return found;
  }

  /** Cambia un control de la pantalla como lo haría el usuario. */
  function change(selector: string, set: (control: HTMLInputElement) => void): void {
    const control = (fixture.nativeElement as HTMLElement).querySelector(selector) as HTMLInputElement;
    set(control);
    control.dispatchEvent(new Event(control.type === 'text' ? 'input' : 'change'));
    fixture.detectChanges();
  }

  /** Crea la pantalla con el contexto guardado en sessionStorage y espera la carga. */
  async function open(context: unknown = { hu: buildHu(), testPlanId: 'plan-1', testPlanTitle: 'Plan Sprint 1' }) {
    if (context) sessionStorage.setItem(CONTEXT_KEY, JSON.stringify(context));
    fixture = TestBed.createComponent(TestRunsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    sessionStorage.removeItem(CONTEXT_KEY);
    spyOn(console, 'error');
    ports = createFakePorts();
    storage = createExecutionStorageSpy();
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);
    await TestBed.configureTestingModule({
      imports: [TestRunsComponent],
      providers: [
        provideRouter([]),
        ...provideFakePorts(ports),
        { provide: ExecutionStorageService, useValue: storage },
        { provide: ToastService, useValue: toast },
        { provide: HuSyncService, useValue: {} },
      ],
    }).compileComponents();
    navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
  });

  afterEach(() => sessionStorage.removeItem(CONTEXT_KEY));

  it('sin HU avisa y no consulta datos', async () => {
    await open(null);
    expect(toast.warning).toHaveBeenCalledWith('No se encontró la HU seleccionada');
    expect(ports.testRuns.listByUser).not.toHaveBeenCalled();
    expect(component.runs.isLoading()).toBeFalse();
  });

  it('toma la HU de la navegación y guarda el contexto para recargas', async () => {
    const hu = buildHu({ id: 'HU-7' });
    spyOn(TestBed.inject(Router), 'getCurrentNavigation').and.returnValue({
      extras: { state: { hu, testPlanId: 'plan-9', testPlanTitle: 'Plan 9' } },
    } as unknown as ReturnType<Router['getCurrentNavigation']>);
    await open(null);
    expect(ports.testRuns.listByUser).toHaveBeenCalledWith(FAKE_USER_ID, 'HU-7');
    const saved = JSON.parse(sessionStorage.getItem(CONTEXT_KEY)!);
    expect(saved.hu.id).toBe('HU-7');
    expect(saved.testPlanId).toBe('plan-9');
  });

  it('muestra las ejecuciones con estado en español, notas y progreso', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ status: 'In Progress', completed_test_cases: 1, notes: 'Humo' }),
      buildTestRunRecord({ id: 'tr-2', name: 'Sanidad', status: 'Blocked', created_at: '2026-01-09T10:00:00.000Z' }),
    ]);
    await open();
    const rows = (fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('Regresión');
    expect(rows[0].textContent).toContain('Humo');
    expect(rows[0].textContent).toContain('En Progreso');
    expect(rows[0].textContent).toContain('50% completado (1/2)');
    expect(rows[1].textContent).toContain('Sin notas');
    expect(rows[1].textContent).toContain('Bloqueado');
    expect(rows[1].textContent).toContain('0% completado (0/2)');
  });

  it('estado vacío: ofrece crear la primera ejecución', async () => {
    await open();
    expect(text()).toContain('No hay ejecuciones');
    expect(text()).toContain('Crea tu primera ejecución');
  });

  it('suma las ejecuciones antiguas sin duplicar las ya vinculadas y deduce su estado', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    storage.getExecutionSummaries.and.resolveTo(
      summariesOf([
        buildExecution(),
        buildExecution({ id: 'exec_ok', testCases: [buildTestCase('a', 'A', ['completed'], { status: 'completed' })] }),
        buildExecution({ id: 'exec_nueva', testCases: [buildTestCase('b', 'B')] }),
        buildExecution({
          id: 'exec_curso',
          testCases: [buildTestCase('c', 'C', ['pending'], { status: 'in-progress' })],
        }),
        buildExecution({ id: 'exec_falla', testCases: [buildTestCase('d', 'D', ['failed'], { status: 'failed' })] }),
      ]),
    );
    await open();
    const status = Object.fromEntries(component.runs.runs().map((r) => [r.id, r.status]));
    expect(status).toEqual({
      'tr-1': 'Failed',
      exec_ok: 'Completed',
      exec_nueva: 'Pending',
      exec_curso: 'In Progress',
      exec_falla: 'Failed',
    });
  });

  it('respeta "Bloqueada" mientras la ejecución vinculada no tenga resultados', async () => {
    const pending = buildExecution({ id: 'exec_p', testCases: [buildTestCase('a', 'A')] });
    const done = buildExecution({
      id: 'exec_c',
      testCases: [buildTestCase('b', 'B', ['completed'], { status: 'completed' })],
    });
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ id: 'tr-p', status: 'Blocked', execution_id: 'exec_p' }),
      buildTestRunRecord({ id: 'tr-c', status: 'Blocked', execution_id: 'exec_c' }),
    ]);
    storage.getExecutionSummaries.and.resolveTo(summariesOf([pending, done]));
    await open();
    expect(component.runs.runs().map((r) => r.status)).toEqual(['Blocked', 'Completed']);
  });

  it('si la base de datos falla lo avisa y permite reintentar', async () => {
    ports.testRuns.listByUser.and.rejectWith(new Error('sin conexión'));
    await open();
    expect(text()).toContain('No se pudieron cargar todas las ejecuciones.');
    expect(text()).not.toContain('No hay ejecuciones');
    ports.testRuns.listByUser.and.resolveTo([]);
    await component.runs.load();
    fixture.detectChanges();
    expect(text()).toContain('No hay ejecuciones');
    expect(text()).not.toContain('No se pudieron cargar');
  });

  it('busca por nombre, id o etiqueta, filtra por estado y ordena por fecha', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ id: 'tr-a', name: 'Humo', tags: ['Web'], created_at: '2026-01-01T00:00:00Z' }),
      buildTestRunRecord({ id: 'tr-b', name: 'Regresión', status: 'Failed', created_at: '2026-01-02T00:00:00Z' }),
    ]);
    await open();
    const ids = () => component.runs.visibleRuns().map((r) => r.id);
    expect(ids()).toEqual(['tr-b', 'tr-a']);
    component.runs.sortOrder.set('oldest');
    expect(ids()).toEqual(['tr-a', 'tr-b']);
    for (const [query, expected] of [
      ['web', 'tr-a'],
      ['REGRES', 'tr-b'],
      ['tr-a', 'tr-a'],
    ]) {
      component.runs.search(query);
      expect(ids()).toEqual([expected]);
    }
    component.runs.search('');
    component.runs.filterByStatus('Failed');
    expect(ids()).toEqual(['tr-b']);
    change('.filter-select', (select) => (select.value = 'Blocked'));
    expect(text()).toContain('No se encontraron ejecuciones que coincidan con tu búsqueda.');
  });

  it('pagina de 6 en 6 y resume el rango', async () => {
    ports.testRuns.listByUser.and.resolveTo(
      Array.from({ length: 8 }, (_, i) => buildTestRunRecord({ id: `tr-${i}`, name: `Corrida ${i}` })),
    );
    await open();
    expect(component.runs.visibleRuns().length).toBe(6);
    expect(text().replace(/\s+/g, ' ')).toContain('Mostrando 1 al 6 de 8 ejecuciones');
    button('Siguiente').click();
    fixture.detectChanges();
    expect(text().replace(/\s+/g, ' ')).toContain('Mostrando 7 al 8 de 8 ejecuciones');
    component.runs.goToPage(component.runs.currentPage() + 1);
    expect(component.runs.currentPage()).toBe(2);
    component.runs.goToPage(1);
    expect(component.runs.currentPage()).toBe(1);
    expect(runPageNumbers(10, 5)).toEqual([1, -1, 4, 5, 6, -1, 10]);
  });

  it('crea una ejecución con los casos elegidos, etiquetas y notas', async () => {
    await open();
    component.openCreateModal();
    component.form.name.set('  Humo  ');
    component.form.tagInput.set(' web ');
    component.form.addTag();
    component.form.tagInput.set('web');
    component.form.addTag();
    component.form.notes.set('nota');
    component.form.toggleCase(component.form.cases()[0]);
    component.form.toggleCase(component.form.cases()[1]);
    component.form.toggleCase(component.form.cases()[0]);
    await component.createRun();

    expect(ports.testRuns.create).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        id: jasmine.stringMatching(/^tr-[0-9a-f]{12}$/),
        user_id: FAKE_USER_ID,
        hu_id: 'HU-100',
        test_plan_id: 'plan-1',
        name: 'Humo',
        status: 'Pending',
        notes: 'nota',
        tags: ['web'],
        include_all_test_cases: false,
        selected_test_case_ids: ['case-2'],
        total_test_cases: 1,
        completed_test_cases: 0,
      }),
    );
    expect(toast.success).toHaveBeenCalledWith('Test Run creado exitosamente');
    expect(component.form.isOpen()).toBeFalse();
    expect(ports.testRuns.listByUser).toHaveBeenCalledTimes(2);
  });

  it('si crear falla avisa y deja el modal abierto; sin nombre no crea', async () => {
    await open();
    component.openCreateModal();
    await component.createRun();
    expect(ports.testRuns.create).not.toHaveBeenCalled();
    ports.testRuns.create.and.rejectWith(new Error('x'));
    component.form.name.set('Humo');
    component.includeAllCases.set(true);
    await component.createRun();
    expect(ports.testRuns.create.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({ total_test_cases: 2 }));
    expect(toast.error).toHaveBeenCalledWith('Error al crear el Test Run');
    expect(component.form.isOpen()).toBeTrue();
    expect(component.form.isCreating()).toBeFalse();
  });

  it('el selector de casos busca y selecciona solo los visibles', async () => {
    await open();
    button('Crear Ejecución').click();
    fixture.detectChanges();
    button('seleccionar casos').click();
    fixture.detectChanges();
    expect(text()).toContain('Seleccionar Casos de Prueba');
    component.form.caseSearch.set('ERRADA');
    component.form.selectVisibleCases();
    expect(component.form.selectedCaseIds()).toEqual(['case-2']);
    expect(component.form.isCaseSelected(component.form.cases()[1])).toBeTrue();
    component.closeCreateModal();
    expect(component.showCaseSelector()).toBeFalse();
  });

  it('ejecutar abre la ejecución solo con los casos de la corrida', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ include_all_test_cases: false, selected_test_case_ids: ['case-2'] }),
    ]);
    await open();
    button('Regresión').click();
    const [commands, extras] = navigate.calls.mostRecent().args;
    expect(commands).toEqual(['/viewer/execute-plan']);
    expect(extras.state.hu.detailedTestCases.map((tc: { dbId: string }) => tc.dbId)).toEqual(['case-2']);
    expect(extras.state).toEqual(
      jasmine.objectContaining({
        testRunId: 'tr-1',
        testRunName: 'Regresión',
        testPlanId: 'plan-1',
        forceNewExecution: true,
      }),
    );
  });

  it('una corrida ya vinculada a una ejecución se reanuda con todos los casos', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open();
    component.executeRun(component.runs.runs()[0]);
    const { state } = navigate.calls.mostRecent().args[1];
    expect(state.forceNewExecution).toBeFalse();
    expect(state.hu.detailedTestCases.length).toBe(2);
  });

  it('elimina las seleccionadas (y su ejecución) tras confirmar', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ execution_id: 'exec_1' }),
      buildTestRunRecord({ id: 'tr-2' }),
    ]);
    await open();
    change('th.check-col input', (box) => (box.checked = true));
    expect(component.selection.allVisibleSelected()).toBeTrue();
    button('Eliminar seleccionadas').click();
    expect(component.selection.deleteMessage()).toContain('eliminar 2 ejecuciones');
    expect(ports.testRuns.delete).not.toHaveBeenCalled();
    await component.selection.confirmDelete();
    expect(storage.deleteExecution).toHaveBeenCalledOnceWith('exec_1');
    expect(ports.testRuns.delete.calls.allArgs()).toEqual([
      ['tr-1', FAKE_USER_ID],
      ['tr-2', FAKE_USER_ID],
    ]);
    expect(toast.success).toHaveBeenCalledWith('2 ejecuciones eliminadas');
    expect(component.selection.selectedIds()).toEqual([]);
  });

  it('cancelar el borrado no elimina nada', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord()]);
    await open();
    component.selection.askToDelete(component.runs.runs()[0]);
    expect(component.selection.deleteMessage()).toContain('la ejecución "Regresión"');
    component.selection.cancelDelete();
    await component.selection.confirmDelete();
    expect(ports.testRuns.delete).not.toHaveBeenCalled();
  });

  it('las migas llevan al listado, al plan y a los escenarios', async () => {
    await open();
    button('Lista de Planes').click();
    expect(navigate).toHaveBeenCalledWith(['/viewer']);
    button('Detalle del Plan').click();
    expect(navigate).toHaveBeenCalledWith(['/viewer'], { queryParams: { id: 'plan-1' } });
    button('Ver escenarios de prueba').click();
    expect(navigate).toHaveBeenCalledWith(
      ['/viewer/hu-scenarios'],
      jasmine.objectContaining({ queryParams: { huId: 'HU-100', testPlanId: 'plan-1' } }),
    );
  });

  it('formatea tiempos relativos', async () => {
    await open();
    const ago = (ms: number) => longTimeAgo(Date.now() - ms);
    expect(ago(0)).toBe('hace un momento');
    expect(ago(60_000)).toBe('hace 1 minuto');
    expect(ago(2 * 3_600_000)).toBe('hace 2 horas');
    expect(ago(3 * 86_400_000)).toBe('hace 3 días');
  });
});
