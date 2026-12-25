import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { SerenityExportService } from '@infrastructure/helpers/export/serenity-export.service';
import { SerenityReportService, SerenityReportState } from '@infrastructure/helpers/export/serenity-report.service';
import { ToastService } from '@core/services/toast.service';
import { PlanExecution } from '@domain/models/hu-data.model';
import { runPageNumbers, shortTimeAgo } from '../runs/run.utils';
import { ManualExecutionComponent } from './manual-execution.component';
import { FakePorts, createFakePorts, provideFakePorts } from '../../../../testing/fake-ports';
import { buildExecution, buildTestCase, summariesOf } from '../../../../testing/fixtures/execution.fixture';
import { FAKE_USER_ID } from '../../../../testing/fixtures/session.fixture';
import { buildDbUserStory, buildFullTestPlan } from '../../../../testing/fixtures/test-plan.fixture';
import { buildTestRunRecord } from '../../../../testing/fixtures/test-run.fixture';

type PickerResult = Awaited<ReturnType<DatabaseService['getPlansForPicker']>>;

describe('ManualExecutionComponent (caracterización)', () => {
  let fixture: ComponentFixture<ManualExecutionComponent>;
  let component: ManualExecutionComponent;
  let ports: FakePorts;
  let db: jasmine.SpyObj<DatabaseService>;
  let storage: jasmine.SpyObj<ExecutionStorageService>;
  let toast: jasmine.SpyObj<ToastService>;
  let report: { state: SerenityReportState; generateReport: jasmine.Spy };
  let navigate: jasmine.Spy;

  const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

  function button(label: string): HTMLButtonElement {
    const found = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
      b.textContent?.trim().includes(label),
    );
    if (!found) throw new Error(`No hay botón "${label}"`);
    return found;
  }

  function picker(overrides: Partial<PickerResult> = {}): PickerResult {
    return { data: [buildFullTestPlan()], count: 1, matchedHuIds: [], ...overrides } as PickerResult;
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function open(executions: PlanExecution[] = []): Promise<void> {
    storage.getExecutionSummaries.and.resolveTo(summariesOf(executions));
    fixture = TestBed.createComponent(ManualExecutionComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await settle();
  }

  async function openModal(): Promise<void> {
    component.openCreateModal();
    await settle();
  }

  beforeEach(async () => {
    spyOn(console, 'error');
    ports = createFakePorts();
    db = jasmine.createSpyObj<DatabaseService>('DatabaseService', ['getPlansForPicker', 'getUserStoryWithTestCases']);
    db.getPlansForPicker.and.resolveTo(picker());
    db.getUserStoryWithTestCases.and.resolveTo(buildDbUserStory());
    storage = jasmine.createSpyObj<ExecutionStorageService>('ExecutionStorageService', [
      'getExecutionSummaries',
      'deleteExecution',
    ]);
    storage.deleteExecution.and.resolveTo();
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);
    report = {
      state: { phase: 'building', statusMessage: 'Armando reporte' } as SerenityReportState,
      generateReport: jasmine.createSpy('generateReport').and.resolveTo(),
    };
    await TestBed.configureTestingModule({
      imports: [ManualExecutionComponent],
      providers: [
        provideRouter([]),
        ...provideFakePorts(ports),
        { provide: DatabaseService, useValue: db },
        { provide: ExecutionStorageService, useValue: storage },
        { provide: SerenityExportService, useValue: {} },
        { provide: SerenityReportService, useValue: report },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents();
    navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
  });

  it('muestra las corridas del usuario con HU, estado, etiquetas y progreso', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ status: 'Failed', completed_test_cases: 1, tags: ['a', 'b', 'c', 'd', 'e'] }),
    ]);
    await open();
    expect(ports.testRuns.listByUser).toHaveBeenCalledWith(FAKE_USER_ID);
    const row = (fixture.nativeElement as HTMLElement).querySelector('tbody tr')!.textContent!.replace(/\s+/g, ' ');
    for (const part of ['Regresión', 'Consulta de saldo', 'Fallido', '+2', '50% (1/2)']) expect(row).toContain(part);
    expect(text()).toContain('Mostrando 1 al 1 de 1 ejecución');
  });

  it('estado vacío; si la base de datos falla lo avisa y permite reintentar', async () => {
    ports.testRuns.listByUser.and.rejectWith(new Error('sin conexión'));
    await open();
    expect(text()).toContain('No se pudieron cargar todas las ejecuciones.');
    expect(text()).not.toContain('No hay ejecuciones');
    ports.testRuns.listByUser.and.resolveTo([]);
    await component.runs.load();
    fixture.detectChanges();
    expect(text()).toContain('No hay ejecuciones');
  });

  it('con un escenario fallido la corrida queda fallida aunque falten otros', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open([
      buildExecution({
        testCases: [buildTestCase('a', 'A', ['failed'], { status: 'failed' }), buildTestCase('b', 'B')],
      }),
    ]);
    expect(component.runs.runs()[0].status).toBe('Failed');
    expect(text()).toContain('Fallido');
  });

  it('el estado y avance de una corrida vinculada salen de su ejecución', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open([
      buildExecution(),
      buildExecution({
        id: 'exec_vieja',
        huTitle: '',
        testCases: [buildTestCase('a', 'A', ['completed'], { status: 'completed' })],
      }),
    ]);
    const [linked, legacy] = component.runs.runs();
    expect([linked.status, linked.completedTestCases, linked.totalTestCases]).toEqual(['Failed', 1, 4]);
    expect([legacy.id, legacy.name, legacy.status]).toEqual(['exec_vieja', 'Ejecución', 'Completed']);
  });

  it('busca por nombre, HU, plan o etiqueta y filtra por estado', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ id: 'a', name: 'Humo', test_plan_title: 'Plan Pagos', tags: ['web'] }),
      buildTestRunRecord({ id: 'b', name: 'Total', hu_title: 'Transferir', status: 'Blocked' }),
    ]);
    await open();
    const search = (q: string) => {
      component.runs.search(q);
      return component.runs.visibleRuns().map((r) => r.id);
    };
    expect(search('humo')).toEqual(['a']);
    expect(search('PAGOS')).toEqual(['a']);
    expect(search('web')).toEqual(['a']);
    expect(search('transferir')).toEqual(['b']);
    expect(search('nada')).toEqual([]);
    fixture.detectChanges();
    expect(text()).toContain('No se encontraron ejecuciones');
    search('');
    component.runs.filterByStatus('Blocked');
    expect(component.runs.visibleRuns().map((r) => r.id)).toEqual(['b']);
  });

  it('ordena por fecha y pagina de 6 en 6', async () => {
    ports.testRuns.listByUser.and.resolveTo(
      Array.from({ length: 7 }, (_, i) =>
        buildTestRunRecord({ id: `r${i}`, created_at: `2026-01-0${i + 1}T00:00:00Z` }),
      ),
    );
    await open();
    expect(component.runs.visibleRuns()[0].id).toBe('r6');
    button('Siguiente').click();
    expect(component.runs.visibleRuns().map((r) => r.id)).toEqual(['r0']);
    component.runs.sortOrder.set('oldest');
    expect(component.runs.visibleRuns().map((r) => r.id)).toEqual(['r6']);
    component.runs.goToPage(1);
    expect(component.runs.visibleRuns()[0].id).toBe('r0');
    expect(runPageNumbers(9, 9)).toEqual([1, -1, 8, 9]);
  });

  it('el modal carga los planes por páginas y acumula al pedir más', async () => {
    db.getPlansForPicker.and.resolveTo(picker({ count: 2 }));
    await open();
    await openModal();
    expect(db.getPlansForPicker).toHaveBeenCalledOnceWith('', 1, 25);
    expect(component.picker.plans()[0].label).toBe('HU HU-2 · Sprint 10');
    expect(text()).toContain('Cargar más (1 de 2)');
    component.picker.loadMore();
    await settle();
    expect(db.getPlansForPicker).toHaveBeenCalledWith('', 2, 25);
    expect(component.picker.plans().length).toBe(2);
    expect(component.picker.hasMore()).toBeFalse();
  });

  it('si cargar los planes falla avisa', async () => {
    db.getPlansForPicker.and.rejectWith(new Error('x'));
    await open();
    await openModal();
    expect(toast.error).toHaveBeenCalledWith('Error al cargar los planes de prueba');
    expect(text()).toContain('No hay planes disponibles.');
  });

  it('la búsqueda de planes espera 300 ms y abre los que coinciden', fakeAsync(() => {
    storage.getExecutionSummaries.and.resolveTo([]);
    fixture = TestBed.createComponent(ManualExecutionComponent);
    component = fixture.componentInstance;
    component.picker.onSearchChange('pag');
    tick(200);
    component.picker.onSearchChange('pagar');
    tick(299);
    expect(db.getPlansForPicker).not.toHaveBeenCalled();
    tick(1);
    flushMicrotasks();
    expect(db.getPlansForPicker).toHaveBeenCalledOnceWith('pagar', 1, 25);
    expect(component.picker.plans()[0].expanded).toBeTrue();
  }));

  it('elegir una HU marca todos sus casos, propone el nombre y permite desmarcar', async () => {
    await open();
    await openModal();
    const [withCases, empty] = component.picker.plans()[0].hus;
    await component.picker.selectHu(empty);
    expect(component.form.selectAllState()).toBe('none');
    component.form.name.set('');
    await component.picker.selectHu(withCases);
    expect(component.form.name()).toBe('Ejecución HU HU-1');
    expect(component.form.selectedCaseIds()).toEqual(['tc-1']);
    expect(component.form.selectAllState()).toBe('all');
    component.form.toggleVisibleCases();
    expect(component.form.selectedCaseIds()).toEqual([]);
    component.form.toggleCase(component.form.cases()[0]);
    expect(component.form.isCaseSelected(component.form.cases()[0])).toBeTrue();
  });

  it('si la HU viene sin casos los trae de la base de datos', async () => {
    await open();
    await openModal();
    const node = component.picker.plans()[0].hus[0];
    node.hu.detailedTestCases = [];
    node.hu.testCasesCount = 1;
    await component.picker.selectHu(node);
    expect(db.getUserStoryWithTestCases).toHaveBeenCalledOnceWith('us-uuid-1');
    expect(component.form.cases()[0].title).toBe('Pago exitoso');

    node.hu.detailedTestCases = [];
    db.getUserStoryWithTestCases.and.rejectWith(new Error('x'));
    await component.picker.selectHu(node);
    expect(toast.error).toHaveBeenCalledWith('Error al cargar los casos de prueba de la HU');
    expect(component.picker.isLoadingCases()).toBeFalse();
  });

  it('etiquetas: predefinidas, propias sin repetir y tope de 10', async () => {
    await open();
    component.form.toggleTag('Smoke');
    component.form.toggleTag('UAT');
    component.form.toggleTag('Smoke');
    component.toggleTagInput();
    component.form.tagInput.set(' propia ');
    component.confirmTag(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(component.form.tags()).toEqual(['UAT', 'propia']);
    expect(component.showTagInput()).toBeFalse();
    ['c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].forEach((tag) => component.form.toggleTag(tag));
    component.form.tagInput.set('once');
    component.form.addTag();
    expect(component.form.tags().length).toBe(10);
  });

  it('crear guarda la corrida con la HU, el plan y los casos marcados', async () => {
    await open();
    await component.createRun();
    expect(toast.warning).toHaveBeenCalledWith('Selecciona un plan/HU y asigna un nombre');
    await openModal();
    await component.picker.selectHu(component.picker.plans()[0].hus[0]);
    component.form.name.set(' Humo ');
    await component.createRun();
    expect(ports.testRuns.create).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        user_id: FAKE_USER_ID,
        hu_id: 'us-uuid-1',
        hu_title: 'Pagar factura',
        test_plan_id: 'plan-1',
        test_plan_title: 'Plan de pagos',
        name: 'Humo',
        include_all_test_cases: false,
        selected_test_case_ids: ['tc-1'],
        total_test_cases: 1,
      }),
    );
    expect(toast.success).toHaveBeenCalledWith('Ejecución creada exitosamente');
    expect(component.form.isOpen()).toBeFalse();
  });

  it('ejecutar abre la pantalla con la HU de la corrida y solo sus casos', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ hu_id: 'us-uuid-1', include_all_test_cases: false, selected_test_case_ids: ['otro'] }),
    ]);
    await open();
    await component.executeRun(component.runs.runs()[0]);
    const [commands, extras] = navigate.calls.mostRecent().args;
    expect(commands).toEqual(['/viewer/execute-plan']);
    expect(extras.state.hu.id).toBe('HU-1');
    expect(extras.state.hu.detailedTestCases).toEqual([]);
    expect(extras.state).toEqual(
      jasmine.objectContaining({ testRunId: 'tr-1', origin: 'manual-execution', forceNewExecution: true }),
    );
    expect(component.openingRunId()).toBeNull();
  });

  it('con ejecución guardada la abre de una vez, sin leer antes la HU', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open();
    await component.executeRun(component.runs.runs()[0]);
    const { state } = navigate.calls.mostRecent().args[1];
    expect(state).toEqual(
      jasmine.objectContaining({ testRunId: 'tr-1', executionId: 'exec_1', forceNewExecution: false }),
    );
    expect(db.getUserStoryWithTestCases).not.toHaveBeenCalled();
  });

  it('si la HU ya no existe ejecuta con una HU mínima', async () => {
    db.getUserStoryWithTestCases.and.resolveTo(null);
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord()]);
    await open();
    await component.executeRun(component.runs.runs()[0]);
    const { state } = navigate.calls.mostRecent().args[1];
    expect(state.hu).toEqual(
      jasmine.objectContaining({ id: 'HU-100', title: 'Consulta de saldo', detailedTestCases: [] }),
    );
    expect(state.forceNewExecution).toBeTrue();
  });

  it('elimina las corridas seleccionadas y su ejecución', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open();
    component.selection.select([component.runs.runs()[0]], true);
    fixture.detectChanges();
    button('Eliminar seleccionadas').click();
    await component.selection.confirmDelete();
    expect(storage.deleteExecution).toHaveBeenCalledOnceWith('exec_1');
    expect(ports.testRuns.delete).toHaveBeenCalledOnceWith('tr-1', FAKE_USER_ID);
    expect(toast.success).toHaveBeenCalledWith('1 ejecución eliminada');
    expect(component.selection.showDeleteModal()).toBeFalse();
  });

  it('formatea tiempos en español y vuelve a la lista de planes', async () => {
    await open();
    const ago = (ms: number) => shortTimeAgo(Date.now() - ms);
    expect([ago(0), ago(300_000), ago(7_200_000), ago(172_800_000)]).toEqual([
      'justo ahora',
      'hace 5 min',
      'hace 2h',
      'hace 2d',
    ]);
    button('Lista de Planes').click();
    expect(navigate).toHaveBeenCalledWith(['/viewer']);
  });
});
