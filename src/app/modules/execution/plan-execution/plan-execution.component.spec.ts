import { Workbook } from 'exceljs';
import { Component, input, output } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { SerenityReportRecord, SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { SyncChange, SyncPreview } from '@domain/usecases/settings-sync/execution-plan-sync';
import { ExecutionPlanSyncService } from '@domain/usecases/settings-sync/execution-plan-sync.service';
import { ToastService } from '@core/services/toast.service';
import { DataEditorComponent } from '@shared/components/data-editor/data-editor.component';
import { EvidenceManagerComponent } from '@shared/components/evidence-manager/evidence-manager.component';
import { ImageEditorComponent } from '@shared/components/image-editor/image-editor.component';
import { HUData, PlanExecution, TestCaseExecution } from '@domain/models/hu-data.model';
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
  readonly tableFormat = input<string[] | undefined>();
  readonly save = output<{ data: unknown[][]; hasHeader: boolean }>();
  readonly cancelled = output<void>();
}

@Component({ selector: 'app-evidence-manager', standalone: true, template: 'Gestionar evidencias' })
class EvidenceManagerStubComponent {
  readonly execution = input<PlanExecution | null>(null);
  readonly huData = input<HUData | null>(null);
  readonly prefillPlanId = input('');
  readonly autoOpen = input(false);
  readonly openSerenityHistory = output<void>();
  readonly downloadSerenityZip = output<void>();
  readonly planValidated = output<string>();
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

const UUID = '11111111-2222-3333-4444-555555555555';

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
  const cases = (): TestCaseExecution[] => component.exec.cases();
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
      expect(component.exec.execution()?.id).toBe('exec_nueva');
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

    it('con el id de la ejecución no consulta la corrida y lee la HU una sola vez', fakeAsync(() => {
      const record = { id: UUID, custom_id: 'HU-1', title: 'Título nuevo', test_cases: [{ id: 'tc-1', title: 'A' }] };
      database.getUserStoryWithTestCases.and.resolveTo(record as never);
      open({
        hu: buildHu({ id: UUID, dbUuid: undefined, detailedTestCases: [] }),
        testRunId: 'run-1',
        executionId: 'exec_1',
      });
      expect(component.exec.execution()?.id).toBe('exec_1');
      expect(titles().length).toBe(4);
      expect(component.exec.execution()?.huTitle).toBe('Título nuevo');
      expect(component.exec.hu()?.id).toBe('HU-1');
      expect(ports.testRuns.findExecutionId).not.toHaveBeenCalled();
      expect(database.getUserStoryWithTestCases).toHaveBeenCalledOnceWith(UUID);
      flush();
    }));

    it('si esa ejecución ya no existe crea otra con los casos elegidos en la corrida, nunca vacía', fakeAsync(() => {
      const test_cases = [
        { id: 'tc-1', title: 'Caso elegido' },
        { id: 'tc-2', title: 'Caso sin elegir' },
      ];
      database.getUserStoryWithTestCases.and.resolveTo({
        id: UUID,
        custom_id: 'HU-1',
        title: 'Login',
        test_cases,
      } as never);
      const run = { includeAllTestCases: false, selectedTestCaseIds: ['tc-1'] };
      open({ hu: buildHu({ id: UUID, dbUuid: undefined, detailedTestCases: [] }), executionId: 'exec_borrada', run });
      expect(storage.getExecutionsByHU).toHaveBeenCalledOnceWith('HU-1');
      expect(titles()).toEqual(['Caso elegido']);
      flush();
    }));

    it('por test run usa la ejecución enlazada', fakeAsync(() => {
      ports.testRuns.findExecutionId.and.resolveTo('exec_1');
      open({ hu: buildHu(), testRunId: 'run-1' });
      expect(ports.testRuns.findExecutionId).toHaveBeenCalledOnceWith('run-1');
      expect(component.exec.execution()?.id).toBe('exec_1');
      flush();
    }));

    it('sin destino usa la más reciente de la HU; si no hay, crea una', fakeAsync(() => {
      const newer = buildExecution({ id: 'exec_2', updatedAt: execution.updatedAt + 1 });
      storage.getExecutionsByHU.and.resolveTo([execution, newer]);
      open({ hu: buildHu() });
      expect(component.exec.execution()?.id).toBe('exec_2');
      fixture.destroy();
      storage.getExecutionsByHU.and.resolveTo([]);
      open({ hu: buildHu({ dbUuid: 'uuid-hu' }) });
      expect(component.exec.execution()?.id).toBe('exec_nueva');
      expect(component.exec.execution()?.huDbUuid).toBe('uuid-hu');
      flush();
    }));

    it('al recargar restaura la ejecución y el paso donde estaba', fakeAsync(() => {
      openExecution();
      component.list.selectStep(1, 1);
      void component.list.setStepStatus(1, 1, 'completed');
      settle();
      fixture.destroy();
      open(undefined);
      expect(component.exec.execution()?.id).toBe('exec_1');
      expect([component.exec.activeCase(), component.exec.activeStep()]).toEqual([1, 1]);
      expect(component.exec.testPlanTitle()).toBe('Plan');
      flush();
    }));

    it('sin HU ni contexto avisa y vuelve', fakeAsync(() => {
      open({ otra: 1 });
      expect(toast.warning).toHaveBeenCalledWith('No se encontró la HU seleccionada');
      expect(router.navigate.calls.mostRecent().args[0]).toEqual(['/viewer/test-runs']);
      // COMPORTAMIENTO ACTUAL: la pantalla sigue en carga; se nota solo si la navegación no ocurre.
      expect(text()).toContain('Cargando ejecución...');
      flush();
    }));

    it('si la carga falla lo informa y permite iniciar otra', fakeAsync(() => {
      storage.getExecution.and.rejectWith(new Error('red'));
      openExecution();
      expect(toast.error).toHaveBeenCalledWith('Error al cargar la ejecución');
      expect(text()).toContain('No hay ejecución en progreso');
      click('Iniciar Nueva Ejecución');
      expect(component.exec.execution()?.id).toBe('exec_nueva');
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
      expect(component.exec.execution()?.huTitle).toBe('Título nuevo');
      expect(component.exec.execution()?.huDbUuid).toBe('uuid-hu');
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
      component.list.filterByStatus('failed');
      settle();
      expect(rows().length).toBe(1);
      expect(text()).toContain('Login con clave errada');
      component.list.searchFor('saldo');
      settle();
      expect(text()).toContain('No se encontraron casos de prueba con el filtro seleccionado.');
      component.list.filterByStatus('all');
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
      expect(component.list.pageNumbers()).toEqual([1, 2, 3, 4, 5, -1, 10]);
      component.list.goToPage(5);
      expect(component.list.pageNumbers()).toEqual([1, -1, 4, 5, 6, -1, 10]);
      component.list.goToPage(10);
      component.list.goToPage(11);
      settle();
      expect(component.list.pageNumbers()).toEqual([1, -1, 6, 7, 8, 9, 10]);
      expect(rows().length).toBe(5);
      expect(text()).toContain('Mostrando 91 - 95 de 95 casos');
      component.list.goToPage(9);
      expect(component.list.currentPage()).toBe(9);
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
      void component.editing.confirmDelete();
      settle();
      expect(storage.cleanupOrphanedImages).toHaveBeenCalledOnceWith(['ev-1']);
      expect(titles()).not.toContain('Login exitoso');
      expect(component.exec.execution()?.deletedTestCaseDbIds).toEqual(['db-tc-1']);
      expect(component.exec.execution()?.deletedTestCaseTitles).toEqual(['login exitoso']);
      expect(ports.testRuns.updateProgress).toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith('Escenario eliminado de la ejecución');
      flush();
    }));

    it('agregar escenario lo deja abierto en la última página', fakeAsync(() => {
      storage.getExecution.and.resolveTo(buildLargeExecution(10));
      openExecution();
      component.list.searchFor('algo');
      click('Agregar escenario');
      expect([component.list.search(), component.list.currentPage(), component.list.expanded()]).toEqual(['', 2, 10]);
      expect(text()).toContain('Nuevo escenario');
      expect(text()).toContain('Nuevo paso');
      flush();
    }));

    it('editar datos exige título y guarda precondiciones y resultado', fakeAsync(() => {
      openExecution();
      caseAction('Login exitoso', 'Editar datos y resultado esperado');
      expect(text()).toContain('Editar escenario');
      component.editing.patchDetails({ title: ' ' });
      click('Guardar');
      expect(toast.warning).toHaveBeenCalledWith('El título del escenario no puede quedar vacío');
      component.editing.patchDetails({ title: ' Login ok ', preconditions: 'P', expectedResults: 'R' });
      click('Guardar');
      expect(cases()[0]).toEqual(
        jasmine.objectContaining({ title: 'Login ok', preconditions: 'P', expectedResults: 'R' }),
      );
      expect(component.editing.details()).toBeNull();
      flush();
    }));

    it('el título editado en la fila se guarda; vacío se restaura', fakeAsync(() => {
      openExecution();
      const edit = (title: string) => {
        const field = host().querySelector<HTMLElement>('.tc-title-text')!;
        component.editing.editTitle('tc-1', field);
        settle();
        field.innerText = title;
        field.dispatchEvent(new Event('blur'));
        settle();
        return host().querySelector<HTMLElement>('.tc-title-text')!.innerText;
      };
      expect(edit('Otro título')).toBe('Otro título');
      expect(titles()[0]).toBe('Otro título');
      expect(edit('')).toBe('Otro título');
      expect(toast.success).toHaveBeenCalledOnceWith('Título actualizado');
      flush();
    }));
  });

  it('eliminar un escenario conserva abierto el que se estaba viendo', fakeAsync(() => {
    openExecution();
    component.list.toggle(2);
    component.list.selectStep(2, 1);
    component.editing.askToDelete(0);
    void component.editing.confirmDelete();
    settle();
    expect(titles()[component.list.expanded()]).toBe('Consulta de saldo');
    expect(component.exec.activeCase()).toBe(1);
    flush();
  }));

  it('el menú ⋮ se cierra al pulsar fuera', fakeAsync(() => {
    openExecution();
    click('Más acciones');
    expect(text()).toContain('Marcar como Completado');
    document.body.click();
    settle();
    expect(text()).not.toContain('Marcar como Completado');
    flush();
  }));

  describe('pasos', () => {
    beforeEach(fakeAsync(() => {
      openExecution();
      row('Consulta de saldo').click();
      settle();
    }));

    it('cambiar el estado de un paso recalcula el del escenario', fakeAsync(() => {
      expect(text()).toContain('PASO 2');
      void component.list.setStepStatus(2, 1, 'completed');
      settle();
      expect(cases()[2].status).toBe('completed');
      expect(component.list.counts().completed).toBe(2);
      flush();
    }));

    it('se agregan, reordenan y eliminan con numeración continua; nunca queda en cero', fakeAsync(() => {
      const steps = () => cases()[2].steps.map((s) => `${s.numero_paso} ${s.accion}`);
      click('Agregar paso');
      expect(steps()).toEqual(['1 Paso 1', '2 Paso 2', '3 Nuevo paso']);
      expect(component.exec.activeStep()).toBe(2);
      component.editing.startDrag(2, 2);
      void component.editing.dropStep(2, 0);
      settle();
      expect(steps()).toEqual(['1 Nuevo paso', '2 Paso 1', '3 Paso 2']);
      component.editing.askToDeleteStep(2, 0);
      expect(steps().length).toBe(3);
      void component.deletion.confirm();
      settle();
      expect(steps()).toEqual(['1 Paso 1', '2 Paso 2']);
      component.editing.askToDeleteStep(3, 0);
      expect(component.deletion.pending()).toBeNull();
      expect(toast.warning).toHaveBeenCalledWith('Un escenario debe tener al menos un paso');
      flush();
    }));

    it('la cuadrícula del reporte se limita entre 1 y 10', fakeAsync(() => {
      component.list.selectStep(2, 0);
      void component.evidence.setReportGrid(25, 0);
      settle();
      const step = component.exec.currentStep()!;
      expect([step.evidenceColumns, step.evidenceRows]).toEqual([10, 1]);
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
      const [first] = component.exec.currentStep()!.evidences;
      void component.evidence.saveDescription(first, ' Pantalla de inicio ');
      settle();
      expect(text()).toContain('Pantalla de inicio');
      const [described] = component.exec.currentStep()!.evidences;
      expect(storage.saveImage).toHaveBeenCalledOnceWith(described);
      void component.evidence.saveDescription(described, 'Pantalla de inicio');
      expect(storage.saveImage).toHaveBeenCalledTimes(1);
      component.evidence.askToRemove('ev-1');
      settle();
      expect(text()).toContain('¿Eliminar esta evidencia del paso?');
      component.deletion.cancel();
      settle();
      expect(storage.deleteImage).not.toHaveBeenCalled();
      component.evidence.askToRemove('ev-1');
      void component.deletion.confirm();
      settle();
      expect(storage.deleteImage).toHaveBeenCalledOnceWith('ev-1');
      expect(toast.success).toHaveBeenCalledWith('Evidencia eliminada');
      click('Ver');
      expect(text()).toContain('Vista Previa de Evidencia');
      flush();
    }));

    it('las que no están en memoria se descargan solo para el paso activo', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { base64Data: undefined })];
      execution.testCases[0].steps[1].evidences = [buildEvidence('ev-2', { base64Data: undefined })];
      storage.hydrateStepEvidence.and.callFake(async (list) => list.map((ev) => ({ ...ev, base64Data: PNG })));
      openExecution();
      expect(storage.hydrateStepEvidence).toHaveBeenCalledTimes(1);
      expect(cases()[0].steps[0].evidences[0].base64Data).toBe(PNG);
      expect(cases()[0].steps[1].evidences[0].base64Data).toBeUndefined();
      component.list.selectStep(0, 1);
      settle();
      expect(cases()[0].steps[1].evidences[0].base64Data).toBe(PNG);
      flush();
    }));

    it('editar una que aún no se descarga espera su imagen; si no llega, no abre el editor vacío', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { base64Data: undefined })];
      storage.hydrateStepEvidence.and.returnValue(new Promise(() => undefined));
      storage.getImage.and.resolveTo(null);
      openExecution();
      void component.evidence.edit(component.exec.currentStep()!.evidences[0]);
      settle();
      expect(component.evidence.imageInEditor()).toBeNull();
      expect(toast.error).toHaveBeenCalledWith('No se pudo cargar la evidencia. Inténtalo de nuevo.');

      storage.getImage.and.resolveTo(buildEvidence('ev-1', { base64Data: PNG, editorStateJson: '{}' }));
      void component.evidence.edit(component.exec.currentStep()!.evidences[0]);
      settle();
      expect(component.evidence.imageInEditor()).toEqual(
        jasmine.objectContaining({ base64Data: PNG, editorStateJson: '{}' }),
      );
      expect(component.exec.currentStep()!.evidences[0].base64Data).toBe(PNG);
      flush();
    }));

    it('la descripción escrita mientras se descarga la imagen se conserva', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { base64Data: undefined })];
      storage.hydrateStepEvidence.and.callFake(async (list) => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return list.map((ev) => ({ ...ev, base64Data: PNG }));
      });
      openExecution();
      void component.evidence.saveDescription(component.exec.currentStep()!.evidences[0], 'Con saldo');
      settle();
      expect(storage.saveImage).not.toHaveBeenCalled();
      tick(1000);
      expect(component.exec.currentStep()!.evidences[0]).toEqual(
        jasmine.objectContaining({ base64Data: PNG, description: 'Con saldo' }),
      );
      flush();
    }));

    it('guardar la imagen editada conserva la original', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { base64Data: PNG })];
      openExecution();
      component.evidence.edit(component.exec.currentStep()!.evidences[0]);
      settle();
      expect(text()).toContain('Editar imagen');
      component.evidence.imageDescription.set('Con flecha');
      void component.evidence.saveEditedImage({ base64: 'editada', stateJson: '{}' });
      settle();
      expect(component.exec.currentStep()!.evidences[0]).toEqual(
        jasmine.objectContaining({
          base64Data: 'editada',
          originalBase64: PNG,
          editorStateJson: '{}',
          description: 'Con flecha',
        }),
      );
      expect(component.evidence.imageInEditor()).toBeNull();
      expect(toast.success).toHaveBeenCalledWith('Imagen guardada correctamente');
      flush();
    }));

    it('la tabla editada se guarda con sus datos', fakeAsync(() => {
      execution.testCases[0].steps[0].evidences = [
        buildEvidence('csv-1', { type: 'csv', base64Data: undefined, tabularData: [['a']] }),
      ];
      openExecution();
      component.evidence.view(component.exec.currentStep()!.evidences[0]);
      settle();
      expect(text()).toContain('Editor de Datos');
      void component.evidence.saveEditedTable({ data: [['b']], hasHeader: false });
      settle();
      expect(component.exec.currentStep()!.evidences[0].tabularData).toEqual([['b']]);
      expect(component.evidence.tableInEditor()).toBeNull();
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
        await component.evidence.uploadTable({ files: [file], value: name } as unknown as HTMLInputElement);
      };
      await upload('datos.txt');
      expect(toast.warning).toHaveBeenCalledWith('Por favor selecciona un archivo .csv o .xlsx');
      await upload('viejo.xls');
      expect(toast.warning).toHaveBeenCalledWith(jasmine.stringMatching('guárdalo como .xlsx'));
      await upload('datos.csv');
      expect(component.evidence.tableInEditor()?.tabularData).toEqual([
        ['account', 'valor', 'nota'],
        ['123456', '1,500,000', 'hola'],
      ]);
      expect(component.exec.currentStep()!.evidences[0].type).toBe('csv');
    });

    it('de un Excel con varias hojas se elige cuál cargar, y conserva su formato', async () => {
      router.getCurrentNavigation.and.returnValue({
        extras: { state: { hu: buildHu(), executionId: 'exec_1' } },
      } as unknown as ReturnType<Router['getCurrentNavigation']>);
      fixture = TestBed.createComponent(PlanExecutionComponent);
      component = fixture.componentInstance;
      await component.ngOnInit();
      const workbook = new Workbook();
      workbook.addWorksheet('Resumen').addRow(['Total']);
      const cell = workbook.addWorksheet('Detalle').getCell('A1');
      cell.value = 'Aprobada';
      cell.font = { bold: true };
      const file = new File([await workbook.xlsx.writeBuffer()], 'datos.xlsx');
      await component.evidence.uploadTable({ files: [file], value: '' } as unknown as HTMLInputElement);
      expect(component.evidence.sheetChoice()?.excel.sheets).toEqual(['Resumen', 'Detalle']);
      await component.evidence.chooseSheet('Detalle');
      const [evidence] = component.exec.currentStep()!.evidences;
      expect(evidence.fileName).toBe('datos.xlsx - Detalle');
      expect(evidence.tabularData).toEqual([['Aprobada']]);
      expect(evidence.tableFormat?.styles[evidence.tableFormat.cells[0][0]]).toEqual(
        jasmine.objectContaining({ bold: true }),
      );
      expect(evidence.csvConfig?.hasHeader).toBeFalse();
      expect(component.evidence.sheetChoice()).toBeNull();
    });
  });

  it('el resumen muestra porcentajes y estado general', fakeAsync(() => {
    openExecution();
    click('Resumen');
    expect(text()).toContain('Resumen de Progreso');
    for (const metric of ['Tasa de Fallo25%', 'Casos Finalizados2', 'Casos en Progreso1', 'Casos Pendientes1'])
      expect(text()).toContain(metric);
    expect(text()).toContain('EstadoFallido');
    expect(text()).toContain('Tasa de Éxito25%');
    [1, 2, 3].forEach((index) => void component.list.setCaseStatus(index, 'completed'));
    settle();
    expect(text()).toContain('EstadoCompletado');
    expect(text()).toContain('Progreso de Ejecución100%');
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
      component.sync.select(1, false);
      settle();
      click('Actualizar plan (1)');
      expect(planSync.apply.calls.mostRecent().args[2].map((c) => c.title)).toEqual(['Login']);
      expect(toast.success).toHaveBeenCalledWith('Plan de pruebas actualizado: 1 cambio(s) sincronizado(s)');
      expect(component.sync.isOpen()).toBeFalse();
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
      void component.history.open();
      settle();
      expect(serenity.loadHistory).toHaveBeenCalledOnceWith('exec_1');
      expect(text()).toContain('Generando...');
      tick(5000);
      fixture.detectChanges();
      expect(text()).toContain('Completado');
      tick(10_000);
      expect(serenity.checkReportStatus).toHaveBeenCalledTimes(1);
      component.history.close();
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
      component.history.reports.set([REPORT]);
      component.attach.validatedPlanId.set('7695070');
      component.attach.start('rep-1');
      expect(component.attach.fileName()).toBe('Consulta_de_saldo.zip');
      await component.attach.confirm(REPORT);
      expect(azure.uploadAttachment).toHaveBeenCalledOnceWith(
        '7695070',
        'Area',
        'Consulta_de_saldo.zip',
        btoa('zip'),
        'Plan de pruebas',
        'proj',
      );
      expect(component.attach.published()).toEqual({ reportId: 'rep-1', planUrl: 'https://azure.local/plan' });
      expect(component.attach.reportId()).toBeNull();
      azure.validateTestPlan.and.rejectWith(new Error('no existe'));
      component.attach.planId.set('1');
      await component.attach.confirm(REPORT);
      expect(toast.error).toHaveBeenCalledWith('Error al vincular: no existe');
    });

    it('sin reportes listos abre el historial', fakeAsync(() => {
      openExecution();
      void component.history.downloadLatest();
      settle();
      expect(toast.warning).toHaveBeenCalledWith('Aún no hay un reporte Serenity generado');
      expect(text()).toContain('Aún no se ha generado ningún reporte');
      component.history.close();
      flush();
    }));
  });
});
