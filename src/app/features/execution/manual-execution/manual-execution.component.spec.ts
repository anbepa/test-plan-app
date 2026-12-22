import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { DatabaseService } from '@core/database/database.service';
import { ExecutionStorageService } from '@core/database/execution-storage.service';
import { SerenityExportService } from '@core/export/serenity-export.service';
import { SerenityReportService, SerenityReportState } from '@core/export/serenity-report.service';
import { ToastService } from '@core/services/toast.service';
import { PlanExecution } from '@shared/models/hu-data.model';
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
  let report: { state: SerenityReportState; generateReport: jasmine.Spy; stopPolling: jasmine.Spy };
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
      stopPolling: jasmine.createSpy('stopPolling'),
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
    await component.loadTestRuns();
    expect(text()).toContain('No hay ejecuciones');
  });

  it('con un escenario fallido la corrida queda fallida aunque falten otros', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open([
      buildExecution({
        testCases: [buildTestCase('a', 'A', ['failed'], { status: 'failed' }), buildTestCase('b', 'B')],
      }),
    ]);
    expect(component.testRuns[0].status).toBe('Failed');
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
    const [linked, legacy] = component.testRuns;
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
      component.searchQuery = q;
      component.onSearchChange();
      return component.paginatedRuns.map((r) => r.id);
    };
    expect(search('humo')).toEqual(['a']);
    expect(search('PAGOS')).toEqual(['a']);
    expect(search('web')).toEqual(['a']);
    expect(search('transferir')).toEqual(['b']);
    expect(search('nada')).toEqual([]);
    fixture.detectChanges();
    expect(text()).toContain('No se encontraron ejecuciones');
    search('');
    component.statusFilter = 'Blocked';
    component.onStatusFilterChange();
    expect(component.paginatedRuns.map((r) => r.id)).toEqual(['b']);
  });

  it('ordena por fecha y pagina de 6 en 6', async () => {
    ports.testRuns.listByUser.and.resolveTo(
      Array.from({ length: 7 }, (_, i) =>
        buildTestRunRecord({ id: `r${i}`, created_at: `2026-01-0${i + 1}T00:00:00Z` }),
      ),
    );
    await open();
    expect(component.paginatedRuns[0].id).toBe('r6');
    button('Siguiente').click();
    expect(component.paginatedRuns.map((r) => r.id)).toEqual(['r0']);
    component.sortOrder = 'oldest';
    component.onSortChange();
    expect(component.paginatedRuns.map((r) => r.id)).toEqual(['r6']);
    component.previousPage();
    expect(component.paginatedRuns[0].id).toBe('r0');
    component.totalPages = 9;
    component.goToPage(9);
    expect(component.getPageNumbers()).toEqual([1, -1, 8, 9]);
  });

  it('el modal carga los planes por páginas y acumula al pedir más', async () => {
    db.getPlansForPicker.and.resolveTo(picker({ count: 2 }));
    await open();
    await openModal();
    expect(db.getPlansForPicker).toHaveBeenCalledOnceWith('', 1, 25);
    expect(component.planTree[0].label).toBe('HU HU-2 · Sprint 10');
    expect(text()).toContain('Cargar más (1 de 2)');
    component.loadMorePlans();
    await settle();
    expect(db.getPlansForPicker).toHaveBeenCalledWith('', 2, 25);
    expect(component.planTree.length).toBe(2);
    expect(component.hasMorePlans).toBeFalse();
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
    component.planSearch = 'pag';
    component.onPlanSearchChange();
    tick(200);
    component.planSearch = 'pagar';
    component.onPlanSearchChange();
    tick(299);
    expect(db.getPlansForPicker).not.toHaveBeenCalled();
    tick(1);
    flushMicrotasks();
    expect(db.getPlansForPicker).toHaveBeenCalledOnceWith('pagar', 1, 25);
    expect(component.planTree[0].expanded).toBeTrue();
  }));

  it('elegir una HU marca todos sus casos, propone el nombre y permite desmarcar', async () => {
    await open();
    await openModal();
    const [withCases, empty] = component.planTree[0].hus;
    await component.selectHuNode(empty);
    expect(component.selectAllState).toBe('none');
    component.newRunName = '';
    await component.selectHuNode(withCases);
    expect(component.newRunName).toBe('Ejecución HU HU-1');
    expect(component.newRunSelectedTestCaseIds).toEqual(['tc-1']);
    expect(component.selectAllState).toBe('all');
    component.toggleSelectAllTestCases();
    expect(component.newRunSelectedTestCaseIds).toEqual([]);
    component.toggleTestCaseSelection(component.selectedHuTestCases[0]);
    expect(component.isTestCaseSelected(component.selectedHuTestCases[0])).toBeTrue();
  });

  it('si la HU viene sin casos los trae de la base de datos', async () => {
    await open();
    await openModal();
    const node = component.planTree[0].hus[0];
    node.hu.detailedTestCases = [];
    node.hu.testCasesCount = 1;
    await component.selectHuNode(node);
    expect(db.getUserStoryWithTestCases).toHaveBeenCalledOnceWith('us-uuid-1');
    expect(component.selectedHuTestCases[0].title).toBe('Pago exitoso');

    node.hu.detailedTestCases = [];
    db.getUserStoryWithTestCases.and.rejectWith(new Error('x'));
    await component.selectHuNode(node);
    expect(toast.error).toHaveBeenCalledWith('Error al cargar los casos de prueba de la HU');
    expect(component.isLoadingTestCases).toBeFalse();
  });

  it('etiquetas: predefinidas, propias sin repetir y tope de 10', async () => {
    await open();
    component.togglePredefinedTag('Smoke');
    component.togglePredefinedTag('UAT');
    component.togglePredefinedTag('Smoke');
    component.toggleTagInput();
    component.tagInput = ' propia ';
    component.onTagKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(component.newRunTags).toEqual(['UAT', 'propia']);
    expect(component.showTagInput).toBeFalse();
    component.predefinedTags.forEach((t) => component.newRunTags.includes(t) || component.togglePredefinedTag(t));
    component.tagInput = 'once';
    component.addTag();
    expect(component.newRunTags.length).toBe(10);
  });

  it('crear guarda la corrida con la HU, el plan y los casos marcados', async () => {
    await open();
    await component.createTestRun();
    expect(toast.warning).toHaveBeenCalledWith('Selecciona un plan/HU y asigna un nombre');
    await openModal();
    await component.selectHuNode(component.planTree[0].hus[0]);
    component.newRunName = ' Humo ';
    await component.createTestRun();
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
    expect(component.showCreateModal).toBeFalse();
  });

  it('ejecutar abre la pantalla con la HU de la corrida y solo sus casos', async () => {
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ hu_id: 'us-uuid-1', include_all_test_cases: false, selected_test_case_ids: ['otro'] }),
    ]);
    await open();
    await component.executeRun(component.testRuns[0]);
    const [commands, extras] = navigate.calls.mostRecent().args;
    expect(commands).toEqual(['/viewer/execute-plan']);
    expect(extras.state.hu.id).toBe('HU-1');
    expect(extras.state.hu.detailedTestCases).toEqual([]);
    expect(extras.state).toEqual(
      jasmine.objectContaining({ testRunId: 'tr-1', origin: 'manual-execution', forceNewExecution: true }),
    );
    expect(component.navigatingRunId).toBeNull();
  });

  it('si la HU ya no existe ejecuta con una HU mínima', async () => {
    db.getUserStoryWithTestCases.and.resolveTo(null);
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open();
    await component.executeRun(component.testRuns[0]);
    const { state } = navigate.calls.mostRecent().args[1];
    expect(state.hu).toEqual(
      jasmine.objectContaining({ id: 'HU-100', title: 'Consulta de saldo', detailedTestCases: [] }),
    );
    expect(state.forceNewExecution).toBeFalse();
  });

  it('elimina las corridas seleccionadas y su ejecución', async () => {
    ports.testRuns.listByUser.and.resolveTo([buildTestRunRecord({ execution_id: 'exec_1' })]);
    await open();
    component.onRunSelectionChange(component.testRuns[0], true);
    fixture.detectChanges();
    button('Eliminar seleccionadas').click();
    await component.deleteRun();
    expect(storage.deleteExecution).toHaveBeenCalledOnceWith('exec_1');
    expect(ports.testRuns.delete).toHaveBeenCalledOnceWith('tr-1', FAKE_USER_ID);
    expect(toast.success).toHaveBeenCalledWith('1 ejecución eliminada');
    expect(component.showDeleteModal).toBeFalse();
  });

  it('el reporte Serenity exige ejecución y avisa al terminar o fallar', fakeAsync(() => {
    storage.getExecutionSummaries.and.resolveTo([]);
    fixture = TestBed.createComponent(ManualExecutionComponent);
    component = fixture.componentInstance;
    ports.testRuns.listByUser.and.resolveTo([
      buildTestRunRecord({ id: 'sin' }),
      buildTestRunRecord({ id: 'con', execution_id: 'exec_1', status: 'Completed' }),
    ]);
    fixture.detectChanges();
    tick();
    const [without, withExec] = component.testRuns;
    expect([component.canDownloadReport(without), component.canDownloadReport(withExec)]).toEqual([false, true]);
    void component.downloadSerenityReport(without);
    expect(toast.warning).toHaveBeenCalledWith('Ejecuta esta prueba y carga evidencias antes de generar el reporte.');

    void component.downloadSerenityReport(withExec);
    tick(300);
    expect(report.generateReport).toHaveBeenCalledOnceWith(withExec);
    expect(component.showSerenityProgress).toBeTrue();
    expect(component.serenityStatusMessage).toBe('Armando reporte');
    report.state = { phase: 'done', statusMessage: '' } as SerenityReportState;
    tick(500);
    expect(toast.success).toHaveBeenCalledWith('Reporte Serenity descargado');
    expect(component.isGeneratingReport('con')).toBeFalse();

    report.generateReport.and.rejectWith(new Error('sin workflow'));
    void component.downloadSerenityReport(withExec);
    flushMicrotasks();
    expect(toast.error).toHaveBeenCalledWith('sin workflow');
    tick(600_000);
  }));

  it('formatea tiempos en español y vuelve a la lista de planes', async () => {
    await open();
    const ago = (ms: number) => component.formatTimeAgo(Date.now() - ms);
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
