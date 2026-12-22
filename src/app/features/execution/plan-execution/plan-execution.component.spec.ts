import { Component, input, output } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ExecutionStorageService } from '@core/database/execution-storage.service';
import { DatabaseService } from '@core/database/database.service';
import { ExportService } from '@core/export/export.service';
import { SerenityReportRecord, SerenityReportService } from '@core/export/serenity-report.service';
import { AzureDevOpsEvidenceService } from '@core/integrations/azure-devops-evidence.service';
import { SyncChange, SyncPreview } from '@core/services/execution-plan-sync';
import { ExecutionPlanSyncService } from '@core/services/execution-plan-sync.service';
import { ToastService } from '@core/services/toast.service';
import { DataEditorComponent } from '@shared/components/data-editor/data-editor.component';
import { EvidenceManagerComponent } from '@shared/components/evidence-manager/evidence-manager.component';
import { ImageEditorComponent } from '@shared/components/image-editor/image-editor.component';
import { HUData, PlanExecution, TestCaseExecution } from '@shared/models/hu-data.model';
import { FakePorts, createFakePorts, provideFakePorts } from '../../../../testing/fake-ports';
import {
  ExecutionStorageSpy,
  buildEvidence,
  buildExecution,
  buildHu,
  buildLargeExecution,
  createExecutionStorageSpy,
} from '../../../../testing/fixtures/execution.fixture';
import { FAKE_USER_ID } from '../../../../testing/fixtures/session.fixture';
import { PlanExecutionComponent } from './plan-execution.component';

const CONTEXT_KEY = 'execute_plan_context_v2';
/** PNG real de 1×1: los editores cargan la imagen de verdad. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

@Component({ selector: 'app-image-editor', standalone: true, template: '' })
class ImageEditorStubComponent {
  readonly imageBase64 = input('');
  readonly clearBase64 = input('');
  readonly editorStateJson = input<string | undefined>();
  readonly imageSaved = output<{ base64: string; stateJson: string }>();
}

@Component({ selector: 'app-data-editor', standalone: true, template: '' })
class DataEditorStubComponent {
  readonly data = input<unknown[][]>([]);
  readonly hasHeader = input(true);
  readonly rowColors = input<string[] | undefined>();
  readonly save = output<{ data: unknown[][]; hasHeader: boolean }>();
  readonly cancelled = output<void>();
}

@Component({ selector: 'app-evidence-manager', standalone: true, template: 'Gestionar evidencias' })
class EvidenceManagerStubComponent {
  readonly execution = input<PlanExecution | null>(null);
  readonly testRun = input<unknown>(null);
  readonly huData = input<HUData | null>(null);
  readonly prefillPlanId = input('');
  readonly autoOpen = input(false);
  readonly openSerenityHistory = output<void>();
  readonly downloadSerenityZip = output<void>();
  readonly planValidated = output<{ planId: string; planTitle: string }>();
}

const REPORT: SerenityReportRecord = {
  id: 'rep-1',
  name: 'Consulta de saldo.zip',
  generatedAt: '2026-01-10T10:00:00Z',
  backend: 'azure',
  status: 'completed',
  progress: 100,
  artifactDownloadUrl: 'https://reportes.local/r.zip',
};
const change = (kind: SyncChange['kind'], title: string): SyncChange =>
  ({
    kind,
    title,
    execTestCaseId: title,
    fields: kind === 'update' ? [{ field: 'title', label: 'Título', before: 'Antes', after: title }] : [],
    stepsCount: 1,
    warnings: [],
    selected: true,
  }) as SyncChange;

describe('PlanExecutionComponent (caracterización)', () => {
  let fixture: ComponentFixture<PlanExecutionComponent>;
  let component: PlanExecutionComponent;
  let storage: ExecutionStorageSpy;
  let ports: FakePorts;
  let toast: jasmine.SpyObj<ToastService>;
  let database: jasmine.SpyObj<DatabaseService>;
  let serenity: jasmine.SpyObj<SerenityReportService>;
  let azure: jasmine.SpyObj<AzureDevOpsEvidenceService>;
  let planSync: jasmine.SpyObj<ExecutionPlanSyncService>;
  let exporter: jasmine.SpyObj<ExportService>;
  let router: jasmine.SpyObj<Router>;
  let execution: PlanExecution;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => (host().textContent ?? '').replace(/\s+/g, ' ');
  const cases = (): TestCaseExecution[] => component.execution!.testCases;
  const titles = (): string[] => cases().map((tc) => tc.title);
  const rows = (): HTMLElement[] =>
    Array.from(host().querySelectorAll<HTMLElement>('[role="button"][tabindex="0"]')).filter((el) =>
      el.querySelector('[aria-label="Más acciones del caso de prueba"]'),
    );

  function button(label: string): HTMLButtonElement {
    const found = Array.from(host().querySelectorAll('button')).find(
      (b) => b.textContent?.trim().includes(label) || b.title === label || b.getAttribute('aria-label') === label,
    );
    if (!found) throw new Error(`No hay botón "${label}"`);
    return found;
  }

  function settle(): void {
    tick(150);
    fixture.detectChanges();
    tick();
  }

  function click(label: string): void {
    button(label).click();
    settle();
  }

  function row(title: string): HTMLElement {
    const found = rows().find((r) => r.textContent?.includes(title));
    if (!found) throw new Error(`No hay escenario "${title}"`);
    return found;
  }

  /** Abre el menú ⋮ de un escenario y elige una acción. */
  function caseAction(title: string, action: string): void {
    row(title).querySelector<HTMLButtonElement>('[aria-label="Más acciones del caso de prueba"]')!.click();
    settle();
    click(action);
  }

  function open(state?: Record<string, unknown>): void {
    router.getCurrentNavigation.and.returnValue({ extras: { state } } as unknown as ReturnType<
      Router['getCurrentNavigation']
    >);
    fixture = TestBed.createComponent(PlanExecutionComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    settle();
    fixture.detectChanges();
  }

  /** Abre la ejecución exec_1 (la del fixture) con su HU. */
  function openExecution(extra: Record<string, unknown> = {}): void {
    open({ hu: buildHu(), testPlanId: 'plan-1', testPlanTitle: 'Plan', executionId: execution.id, ...extra });
  }

  beforeEach(async () => {
    localStorage.removeItem(CONTEXT_KEY);
    localStorage.removeItem('hu_sync_cache');
    execution = buildExecution();
    storage = createExecutionStorageSpy([execution]);
    ports = createFakePorts();
    ports.testRuns.findExecutionId.and.resolveTo(null);
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);
    database = jasmine.createSpyObj<DatabaseService>('DatabaseService', ['getUserStoryWithTestCases']);
    serenity = jasmine.createSpyObj<SerenityReportService>('SerenityReportService', [
      'loadHistory',
      'checkReportStatus',
      'removeFromHistory',
      'getFreshDownloadUrl',
      'downloadReport',
      'generateReport',
      'stopPolling',
    ]);
    serenity.loadHistory.and.resolveTo([]);
    azure = jasmine.createSpyObj<AzureDevOpsEvidenceService>('AzureDevOpsEvidenceService', [
      'validateTestPlan',
      'uploadAttachment',
    ]);
    planSync = jasmine.createSpyObj<ExecutionPlanSyncService>('ExecutionPlanSyncService', [
      'resolveHuDbUuid',
      'preview',
      'apply',
    ]);
    planSync.resolveHuDbUuid.and.returnValue('hu-uuid');
    exporter = jasmine.createSpyObj<ExportService>('ExportService', ['exportExecutionToDOCX', 'exportExecutionToPDF']);
    router = jasmine.createSpyObj<Router>('Router', ['getCurrentNavigation', 'navigate']);
    spyOn(window, 'scrollTo');
    spyOn(console, 'error');
    spyOn(console, 'warn');

    await TestBed.configureTestingModule({
      imports: [PlanExecutionComponent, FormsModule],
      providers: [
        ...provideFakePorts(ports),
        { provide: ExecutionStorageService, useValue: storage },
        { provide: ToastService, useValue: toast },
        { provide: DatabaseService, useValue: database },
        { provide: SerenityReportService, useValue: serenity },
        { provide: AzureDevOpsEvidenceService, useValue: azure },
        { provide: ExecutionPlanSyncService, useValue: planSync },
        { provide: ExportService, useValue: exporter },
        { provide: HttpClient, useValue: {} },
        { provide: Router, useValue: router },
      ],
    })
      .overrideComponent(PlanExecutionComponent, {
        remove: { imports: [ImageEditorComponent, DataEditorComponent, EvidenceManagerComponent] },
        add: { imports: [ImageEditorStubComponent, DataEditorStubComponent, EvidenceManagerStubComponent] },
      })
      .compileComponents();
  });

  afterEach(() => {
    localStorage.removeItem(CONTEXT_KEY);
    localStorage.removeItem('hu_sync_cache');
  });

  describe('qué ejecución se abre', () => {
    it('la indicada en la navegación, con sus escenarios, estados y avance', fakeAsync(() => {
      openExecution();
      expect(storage.setActiveExecutionId).toHaveBeenCalledWith('exec_1');
      expect(storage.createPlanExecution).not.toHaveBeenCalled();
      expect(text()).toContain('Consulta de saldo');
      expect(text()).toContain('Todos (4)');
      expect(rows().map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
        'Login exitoso Completado',
        'Login con clave errada Falló',
        'Consulta de saldo En Progreso',
        'Cierre de sesión Pendiente',
      ]);
      // 5 de 7 pasos ejecutados (completados o fallidos).
      expect(text()).toContain('71%');
      flush();
    }));

    it('forceNewExecution crea una nueva y la enlaza al test run', fakeAsync(() => {
      openExecution({ forceNewExecution: true, testRunId: 'run-1' });
      expect(component.execution?.id).toBe('exec_nueva');
      expect(titles()).toEqual(['Login exitoso', 'Login con clave errada']);
      expect(storage.saveExecutionNow).toHaveBeenCalled();
      expect(ports.testRuns.linkExecution).toHaveBeenCalledOnceWith('run-1', FAKE_USER_ID, 'exec_nueva');
      flush();
    }));

    it('al recargar tras crearla se abre la misma, no otra vacía', fakeAsync(() => {
      const before = history.state;
      history.replaceState({ navigationId: 1, forceNewExecution: true, testRunId: 'run-1' }, '');
      openExecution({ forceNewExecution: true, testRunId: 'run-1' });
      const afterReload = history.state;
      history.replaceState(before, '');
      expect(afterReload).toEqual({
        navigationId: 1,
        forceNewExecution: false,
        testRunId: 'run-1',
        executionId: 'exec_nueva',
      });
      flush();
    }));

    it('por test run usa la ejecución enlazada', fakeAsync(() => {
      ports.testRuns.findExecutionId.and.resolveTo('exec_1');
      open({ hu: buildHu(), testRunId: 'run-1' });
      expect(ports.testRuns.findExecutionId).toHaveBeenCalledOnceWith('run-1');
      expect(component.execution?.id).toBe('exec_1');
      flush();
    }));

    it('sin destino usa la más reciente de la HU; si no hay, crea una', fakeAsync(() => {
      const newer = buildExecution({ id: 'exec_2', updatedAt: execution.updatedAt + 1 });
      storage.getExecutionsByHU.and.resolveTo([execution, newer]);
      open({ hu: buildHu() });
      expect(component.execution?.id).toBe('exec_2');
      fixture.destroy();
      storage.getExecutionsByHU.and.resolveTo([]);
      open({ hu: buildHu({ dbUuid: 'uuid-hu' }) });
      expect(component.execution?.id).toBe('exec_nueva');
      expect(component.execution?.huDbUuid).toBe('uuid-hu');
      flush();
    }));

    it('al recargar restaura la ejecución y el paso donde estaba', fakeAsync(() => {
      openExecution();
      component.selectTestCase(1);
      component.selectStep(1);
      fixture.destroy();
      open(undefined);
      expect(component.execution?.id).toBe('exec_1');
      expect([component.activeTestCaseIndex, component.activeStepIndex]).toEqual([1, 1]);
      expect(component.testPlanTitle).toBe('Plan');
      flush();
    }));

    it('sin HU ni contexto avisa y vuelve', fakeAsync(() => {
      open({ otra: 1 });
      expect(toast.warning).toHaveBeenCalledWith('No se encontró la HU seleccionada');
      expect(router.navigate.calls.mostRecent().args[0]).toEqual(['/viewer/test-runs']);
      // COMPORTAMIENTO ACTUAL: isLoading queda en true; se nota solo si la navegación no ocurre.
      expect(text()).toContain('Cargando ejecución...');
      flush();
    }));

    it('si la carga falla lo informa y permite iniciar otra', fakeAsync(() => {
      storage.getExecution.and.rejectWith(new Error('red'));
      openExecution();
      expect(toast.error).toHaveBeenCalledWith('Error al cargar la ejecución');
      expect(text()).toContain('No hay ejecución en progreso');
      click('Iniciar Nueva Ejecución');
      expect(component.execution?.id).toBe('exec_nueva');
      expect(toast.success).toHaveBeenCalledWith('Nueva ejecución iniciada');
      flush();
    }));

    it('la ejecución es una foto: de la HU actual solo se toma el título', fakeAsync(() => {
      database.getUserStoryWithTestCases.and.resolveTo({
        id: 'uuid-hu',
        custom_id: 'HU-100',
        title: 'Título nuevo',
        test_cases: [{ id: 'x', title: 'Caso nuevo', test_case_steps: [] }],
      } as never);
      openExecution({ hu: buildHu({ dbUuid: 'uuid-hu' }) });
      expect(component.execution?.huTitle).toBe('Título nuevo');
      expect(component.execution?.huDbUuid).toBe('uuid-hu');
      expect(titles()).not.toContain('Caso nuevo');
      flush();
    }));

    it('Volver regresa al origen', fakeAsync(() => {
      openExecution({ origin: 'manual-execution' });
      click('← Volver');
      expect(router.navigate).toHaveBeenCalledOnceWith(['/manual-execution']);
      flush();
    }));
  });

  describe('lista de escenarios', () => {
    it('filtra por estado y por texto', fakeAsync(() => {
      openExecution();
      component.statusFilter = 'failed';
      component.onFilterChange();
      settle();
      expect(rows().length).toBe(1);
      expect(text()).toContain('Login con clave errada');
      component.searchQuery = 'saldo';
      settle();
      expect(text()).toContain('No se encontraron casos de prueba con el filtro seleccionado.');
      component.statusFilter = 'all';
      settle();
      expect(rows().length).toBe(1);
      click('Limpiar búsqueda');
      expect(rows().length).toBe(4);
      flush();
    }));

    it('pagina de diez en diez y abrevia los números', fakeAsync(() => {
      execution = buildLargeExecution(95);
      storage.getExecution.and.resolveTo(execution);
      openExecution();
      expect(rows().length).toBe(10);
      expect(component.visiblePages).toEqual([1, 2, 3, 4, 5, -1, 10]);
      component.goToPage(5);
      expect(component.visiblePages).toEqual([1, -1, 4, 5, 6, -1, 10]);
      component.goToPage(10);
      component.nextPage();
      settle();
      expect(component.visiblePages).toEqual([1, -1, 6, 7, 8, 9, 10]);
      expect(rows().length).toBe(5);
      expect(text()).toContain('Mostrando 91 - 95 de 95 casos');
      component.previousPage();
      expect(component.currentPage).toBe(9);
      flush();
    }));

    it('marcar todo un escenario actualiza pasos, avance, guarda y sincroniza la corrida', fakeAsync(() => {
      openExecution({ testRunId: 'run-1' });
      ports.testRuns.updateProgress.calls.reset();
      storage.saveExecutionNow.calls.reset();
      caseAction('Cierre de sesión', 'Marcar como Completado');
      expect(cases()[3].status).toBe('completed');
      expect(cases()[3].steps[0].status).toBe('completed');
      expect(storage.saveExecutionNow).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith('Estado actualizado');
      expect(text()).toContain('86%');
      flush();
      expect(ports.testRuns.updateProgress).toHaveBeenCalledTimes(1);
      expect(ports.testRuns.updateProgress.calls.mostRecent().args[0]).toBe('run-1');
    }));

    it('eliminar pide confirmación, limpia evidencias y recuerda el caso eliminado', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1')];
      openExecution({ testRunId: 'run-1' });
      caseAction('Login exitoso', 'Eliminar de esta ejecución');
      expect(text()).toContain('¿Estás seguro de eliminar este escenario?');
      expect(titles().length).toBe(4);
      void component.confirmDeleteTestCase();
      settle();
      expect(storage.cleanupOrphanedImages).toHaveBeenCalledOnceWith(['ev-1']);
      expect(titles()).not.toContain('Login exitoso');
      expect(component.execution?.deletedTestCaseDbIds).toEqual(['db-tc-1']);
      expect(component.execution?.deletedTestCaseTitles).toEqual(['login exitoso']);
      expect(ports.testRuns.updateProgress).toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith('Escenario eliminado de la ejecución');
      flush();
    }));

    it('agregar escenario lo deja abierto en la última página', fakeAsync(() => {
      storage.getExecution.and.resolveTo(buildLargeExecution(10));
      openExecution();
      component.searchQuery = 'algo';
      click('Agregar escenario');
      expect([component.searchQuery, component.currentPage, component.expandedTestCaseIndex]).toEqual(['', 2, 10]);
      expect(text()).toContain('Nuevo escenario');
      expect(text()).toContain('Nuevo paso');
      flush();
    }));

    it('editar datos exige título y guarda precondiciones y resultado', fakeAsync(() => {
      openExecution();
      caseAction('Login exitoso', 'Editar datos y resultado esperado');
      expect(text()).toContain('Editar escenario');
      component.scenarioDetailsDraft.title = ' ';
      click('Guardar');
      expect(toast.warning).toHaveBeenCalledWith('El título del escenario no puede quedar vacío');
      component.scenarioDetailsDraft = { title: ' Login ok ', preconditions: 'P', expectedResults: 'R' };
      click('Guardar');
      expect(cases()[0]).toEqual(
        jasmine.objectContaining({ title: 'Login ok', preconditions: 'P', expectedResults: 'R' }),
      );
      expect(component.showScenarioDetailsModal).toBeFalse();
      flush();
    }));

    it('el título editado en la fila se guarda; vacío se restaura', fakeAsync(() => {
      openExecution();
      const target = document.createElement('span');
      target.innerText = 'Otro título';
      void component.finishEditingTitle(cases()[0], { target });
      settle();
      expect(titles()[0]).toBe('Otro título');
      target.innerText = '';
      void component.finishEditingTitle(cases()[0], { target });
      expect(target.innerText).toBe('Otro título');
      expect(toast.success).toHaveBeenCalledOnceWith('Título actualizado');
      flush();
    }));
  });

  describe('pasos', () => {
    beforeEach(fakeAsync(() => {
      openExecution();
      row('Consulta de saldo').click();
      settle();
    }));

    it('cambiar el estado de un paso recalcula el del escenario', fakeAsync(() => {
      expect(text()).toContain('PASO 2');
      void component.updateStepStatusInAccordion(2, 1, 'completed');
      settle();
      expect(cases()[2].status).toBe('completed');
      expect(component.getCountByStatus('completed')).toBe(2);
      flush();
    }));

    it('se agregan, reordenan y eliminan con numeración continua; nunca queda en cero', fakeAsync(() => {
      const steps = () => cases()[2].steps.map((s) => `${s.numero_paso} ${s.accion}`);
      click('Agregar paso');
      expect(steps()).toEqual(['1 Paso 1', '2 Paso 2', '3 Nuevo paso']);
      expect(component.activeStepIndex).toBe(2);
      component.onStepDragStart(2, 2);
      void component.onStepDrop(2, 0);
      settle();
      expect(steps()).toEqual(['1 Nuevo paso', '2 Paso 1', '3 Paso 2']);
      const event = new MouseEvent('click');
      void component.deleteStep(2, 0, event);
      settle();
      expect(steps()).toEqual(['1 Paso 1', '2 Paso 2']);
      void component.deleteStep(3, 0, event);
      expect(toast.warning).toHaveBeenCalledWith('Un escenario debe tener al menos un paso');
      flush();
    }));

    it('siguiente y anterior recorren pasos y escenarios', fakeAsync(() => {
      component.selectTestCase(2);
      const at = () => [component.activeTestCaseIndex, component.activeStepIndex];
      void component.nextStep();
      expect(at()).toEqual([2, 1]);
      void component.nextStep();
      expect(at()).toEqual([3, 0]);
      void component.nextStep();
      expect(toast.success).toHaveBeenCalledWith('¡Has completado todos los pasos!');
      component.previousStep();
      expect(at()).toEqual([2, 1]);
      flush();
    }));

    it('completar el último paso activo completa el escenario y sincroniza el test run', fakeAsync(() => {
      component.selectTestCase(3);
      void component.updateStepStatus('completed');
      settle();
      expect(storage.updateStepStatus).toHaveBeenCalledOnceWith('exec_1', 'tc-4', 'tc-4-step-1', 'completed');
      expect(cases()[3].status).toBe('completed');
      expect(cases()[3].completedAt).toBeDefined();
      flush();
    }));

    it('la cuadrícula del reporte se limita entre 1 y 10', fakeAsync(() => {
      component.selectTestCase(2);
      void component.updateGridConfig(25, 0);
      settle();
      const step = component.currentStep!;
      expect([step.evidenceColumns, step.evidenceRows]).toEqual([10, 1]);
      expect(component.getGridCells(step).length).toBe(10);
      flush();
    }));
  });

  describe('evidencias', () => {
    it('muestra la galería, edita la descripción y elimina', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { base64Data: PNG }), buildEvidence('ev-2')];
      openExecution();
      row('Login exitoso').click();
      settle();
      expect(host().querySelectorAll('img[alt="Evidencia"]').length).toBe(2);
      expect(text()).toContain('2evidencias');
      const [first] = component.currentStep!.evidences;
      void component.saveImageDescription(first, ' Pantalla de inicio ');
      settle();
      expect(text()).toContain('Pantalla de inicio');
      expect(storage.saveImage).toHaveBeenCalledOnceWith(first);
      void component.saveImageDescription(first, 'Pantalla de inicio');
      expect(storage.saveImage).toHaveBeenCalledTimes(1);
      click('Eliminar');
      expect(storage.deleteImage).toHaveBeenCalledOnceWith('ev-1');
      expect(toast.success).toHaveBeenCalledWith('Imagen eliminada');
      click('Ver');
      expect(text()).toContain('Vista Previa de Evidencia');
      flush();
    }));

    it('las que no están en memoria se descargan solo para el paso activo', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { base64Data: undefined })];
      execution.testCases[0].steps[1].evidences = [buildEvidence('ev-2', { base64Data: undefined })];
      storage.hydrateStepEvidence.and.callFake(async (list) => list.map((ev) => ({ ...ev, base64Data: PNG })));
      openExecution();
      expect(storage.buildStorageIndex).toHaveBeenCalledTimes(1);
      expect(storage.hydrateStepEvidence).toHaveBeenCalledTimes(1);
      expect(cases()[0].steps[0].evidences[0].base64Data).toBe(PNG);
      expect(cases()[0].steps[1].evidences[0].base64Data).toBeUndefined();
      component.selectStepInAccordion(0, 1);
      settle();
      expect(cases()[0].steps[1].evidences[0].base64Data).toBe(PNG);
      flush();
    }));

    it('guardar la imagen editada conserva la original', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { base64Data: PNG })];
      openExecution();
      const evidence = component.currentStep!.evidences[0];
      component.openAssetEditor(evidence);
      settle();
      expect(text()).toContain('Editar imagen');
      component.pendingImageDescription = 'Con flecha';
      void component.onImageSaved({ base64: 'editada', stateJson: '{}' });
      settle();
      expect(evidence).toEqual(
        jasmine.objectContaining({
          base64Data: 'editada',
          originalBase64: PNG,
          editorStateJson: '{}',
          description: 'Con flecha',
        }),
      );
      expect(component.showImageEditor).toBeFalse();
      expect(toast.success).toHaveBeenCalledWith('Imagen guardada correctamente');
      flush();
    }));

    it('la tabla editada se guarda con sus datos', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [
        buildEvidence('csv-1', { type: 'csv', base64Data: undefined, tabularData: [['a']] }),
      ];
      openExecution();
      component.openImageViewer(component.currentStep!.evidences[0]);
      settle();
      expect(text()).toContain('Editor de Datos');
      void component.onDataSaved({ data: [['b']], hasHeader: false });
      settle();
      expect(component.currentStep!.evidences[0].tabularData).toEqual([['b']]);
      expect(component.showDataEditor).toBeFalse();
      flush();
    }));

    it('subir un CSV da formato a los números y lo abre para editar', async () => {
      router.getCurrentNavigation.and.returnValue({
        extras: { state: { hu: buildHu(), executionId: 'exec_1' } },
      } as unknown as ReturnType<Router['getCurrentNavigation']>);
      fixture = TestBed.createComponent(PlanExecutionComponent);
      component = fixture.componentInstance;
      await component.ngOnInit();
      const upload = async (name: string) => {
        const file = new File(['account,valor,nota\n123456,1500000,hola'], name);
        await component.onCsvSelected({ target: { files: [file], value: name } });
      };
      await upload('datos.txt');
      expect(toast.warning).toHaveBeenCalledWith('Por favor selecciona un archivo .csv');
      await upload('datos.csv');
      for (let i = 0; i < 100 && component.isParsingFile; i++) await new Promise((r) => setTimeout(r, 50));
      expect(component.pendingTabularData).toEqual([
        ['account', 'valor', 'nota'],
        ['123456', '1,500,000', 'hola'],
      ]);
      expect(component.showDataEditor).toBeTrue();
      expect(component.currentStep!.evidences[0].type).toBe('csv');
    });
  });

  it('el resumen muestra porcentajes y estado general', fakeAsync(() => {
    openExecution();
    click('Resumen');
    expect(text()).toContain('Resumen de Progreso');
    expect(component.getSummaryStats()).toEqual({
      passRate: 25,
      failRate: 25,
      executed: 2,
      inProgress: 1,
      pending: 1,
    });
    expect(text()).toContain('EstadoFallido');
    expect(text()).toContain('Tasa de Éxito25%');
    execution.testCases.forEach((tc) => tc.steps.forEach((s) => (s.status = 'completed')));
    expect(component.getExecutionStatusLabel()).toBe('Completado');
    flush();
  }));

  it('exportar a Word y PDF informa el resultado', fakeAsync(() => {
    openExecution();
    exporter.exportExecutionToDOCX.and.resolveTo();
    exporter.exportExecutionToPDF.and.rejectWith(new Error('x'));
    void component.exportToDOCX();
    void component.exportToPDF();
    settle();
    expect(toast.success).toHaveBeenCalledWith('Ejecución exportada a DOCX exitosamente');
    expect(toast.error).toHaveBeenCalledWith('Error al exportar la ejecución a PDF');
    expect([component.isExporting, component.isExportingPdf]).toEqual([false, false]);
    flush();
  }));

  describe('sincronizar con el plan', () => {
    const preview = (changes: SyncChange[]): SyncPreview => ({ changes, unchangedCount: 2, notInExecutionCount: 1 });

    it('muestra los cambios, permite elegir y aplica solo los marcados', fakeAsync(() => {
      planSync.preview.and.resolveTo(preview([change('update', 'Login'), change('create', 'Nuevo')]));
      planSync.apply.and.resolveTo({ applied: 1, failures: [], updatedHu: null } as never);
      openExecution();
      click('Sincronizar con plan');
      for (const label of ['1 editados', '1 nuevos', '0 eliminados', '2 sin cambios', '1 fuera de esta ejecución'])
        expect(text()).toContain(label);
      click('Ver detalle');
      expect(text()).toContain('Desde la ejecución');
      component.planSyncPreview!.changes[1].selected = false;
      settle();
      click('Actualizar plan (1)');
      expect(planSync.apply.calls.mostRecent().args[2].map((c) => c.title)).toEqual(['Login']);
      expect(toast.success).toHaveBeenCalledWith('Plan de pruebas actualizado: 1 cambio(s) sincronizado(s)');
      expect(component.showPlanSyncModal).toBeFalse();
      flush();
    }));

    it('si algo falla lo nombra y vuelve a comparar', fakeAsync(() => {
      planSync.preview.and.resolveTo(preview([change('update', 'Login')]));
      planSync.apply.and.resolveTo({ applied: 0, failures: ['Login'], updatedHu: null } as never);
      openExecution();
      click('Sincronizar con plan');
      click('Actualizar plan (1)');
      expect(toast.error).toHaveBeenCalledWith('No se pudieron sincronizar 1 escenario(s): Login');
      expect(planSync.preview).toHaveBeenCalledTimes(2);
      flush();
    }));

    it('sin HU identificable explica por qué no puede', fakeAsync(() => {
      planSync.resolveHuDbUuid.and.returnValue(null);
      openExecution();
      click('Sincronizar con plan');
      expect(text()).toContain('No se pudo identificar la HU de esta ejecución en el plan de pruebas.');
      expect(planSync.preview).not.toHaveBeenCalled();
      flush();
    }));
  });

  describe('reporte Serenity', () => {
    it('el historial se consulta y revisa los pendientes cada 5 segundos', fakeAsync(() => {
      const pending: SerenityReportRecord = { ...REPORT, status: 'pending', artifactDownloadUrl: undefined };
      serenity.loadHistory.and.resolveTo([pending]);
      serenity.checkReportStatus.and.resolveTo(REPORT);
      openExecution();
      void component.openSerenityHistoryModal();
      settle();
      expect(serenity.loadHistory).toHaveBeenCalledOnceWith('exec_1');
      expect(text()).toContain('Generando...');
      tick(5000);
      fixture.detectChanges();
      expect(text()).toContain('Completado');
      tick(10_000);
      expect(serenity.checkReportStatus).toHaveBeenCalledTimes(1);
      component.closeSerenityHistory();
      flush();
    }));

    it('publica el reporte en el plan validado de Azure', async () => {
      router.getCurrentNavigation.and.returnValue({
        extras: { state: { hu: buildHu(), executionId: 'exec_1' } },
      } as unknown as ReturnType<Router['getCurrentNavigation']>);
      fixture = TestBed.createComponent(PlanExecutionComponent);
      component = fixture.componentInstance;
      await component.ngOnInit();
      azure.validateTestPlan.and.resolveTo({
        planId: '7695070',
        planTitle: 'Plan de pruebas',
        areaPath: 'Area',
        projectId: 'proj',
        sourceUrl: 'https://azure.local/plan',
      } as never);
      azure.uploadAttachment.and.resolveTo();
      serenity.downloadReport.and.resolveTo(new Blob(['zip']));
      component.serenityHistory = [REPORT];
      component.onEvidencePlanValidated({ planId: '7695070', planTitle: 'Plan de pruebas' });
      component.startAttachToPlan('rep-1');
      expect(component.attachFileNameInput).toBe('Consulta_de_saldo.zip');
      await component.confirmAttachToPlan(REPORT);
      expect(azure.uploadAttachment).toHaveBeenCalledOnceWith(
        '7695070',
        'Area',
        'Consulta_de_saldo.zip',
        btoa('zip'),
        'Plan de pruebas',
        'proj',
      );
      expect(component.lastAttachedPlanUrl).toBe('https://azure.local/plan');
      expect(component.attachingReportId).toBeNull();
      azure.validateTestPlan.and.rejectWith(new Error('no existe'));
      component.attachPlanIdInput = '1';
      await component.confirmAttachToPlan(REPORT);
      expect(toast.error).toHaveBeenCalledWith('Error al vincular: no existe');
    });

    it('sin reportes listos abre el historial', fakeAsync(() => {
      openExecution();
      void component.downloadLatestSerenityZip();
      settle();
      expect(toast.warning).toHaveBeenCalledWith('Aún no hay un reporte Serenity generado');
      expect(text()).toContain('Aún no se ha generado ningún reporte');
      component.closeSerenityHistory();
      flush();
    }));

    it('muestra fechas relativas', fakeAsync(() => {
      openExecution();
      const ago = (ms: number) => component.formatSerenityRelative(new Date(Date.now() - ms).toISOString());
      const min = 60_000;
      expect([ago(5000), ago(5 * min), ago(3 * 60 * min), ago(25 * 60 * min), ago(72 * 60 * min)]).toEqual([
        'hace unos segundos',
        'hace 5 min',
        'hace 3 h',
        'ayer',
        'hace 3 días',
      ]);
      expect(component.formatSerenityRelative('')).toBe('');
      flush();
    }));
  });
});
