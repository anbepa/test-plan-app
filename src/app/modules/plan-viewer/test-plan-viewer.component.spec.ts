import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { ToastService } from '@core/services/toast.service';
import { HUData } from '@domain/models/hu-data.model';
import {
  capitalizeWords,
  formatDate,
  formatDateTime,
  mainSprint,
  pageNumbers,
  stepsCount,
  testCaseCount,
  userStoriesCount,
} from './plan-list.utils';
import { TestPlanViewerComponent } from './test-plan-viewer.component';
import { FakePorts, createFakePorts, provideFakePorts } from '../../../testing/fake-ports';
import { FAKE_USER_ID } from '../../../testing/fixtures/session.fixture';
import { buildHuData } from '../../../testing/fixtures/hu.fixture';
import {
  buildDbUserStory,
  buildFullTestPlan,
  buildPlanHeader,
  buildPlanHeaders,
} from '../../../testing/fixtures/test-plan.fixture';

describe('TestPlanViewerComponent (caracterización)', () => {
  let fixture: ComponentFixture<TestPlanViewerComponent>;
  let component: TestPlanViewerComponent;
  let ports: FakePorts;
  let toast: jasmine.SpyObj<ToastService>;
  let exportService: jasmine.SpyObj<ExportService>;
  let ai: jasmine.SpyObj<AiUnifiedService>;
  let router: Router;
  let navigate: jasmine.Spy;
  let queryParams$: BehaviorSubject<Record<string, string>>;

  async function setup(initialQuery: Record<string, string> = {}): Promise<void> {
    ports = createFakePorts();
    ports.testPlans.getById.and.callFake(async () => buildFullTestPlan());
    toast = jasmine.createSpyObj<ToastService>('ToastService', [
      'success',
      'error',
      'warning',
      'info',
      'loading',
      'update',
      'dismiss',
    ]);
    toast.loading.and.returnValue('toast-1');
    exportService = jasmine.createSpyObj<ExportService>('ExportService', ['exportToDOCX']);
    exportService.exportToDOCX.and.resolveTo();
    ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', [
      'generateRiskStrategy',
      'generateEnhancedStaticSectionContent',
    ]);
    queryParams$ = new BehaviorSubject<Record<string, string>>(initialQuery);

    await TestBed.configureTestingModule({
      imports: [TestPlanViewerComponent],
      providers: [
        provideRouter([]),
        ...provideFakePorts(ports),
        { provide: ToastService, useValue: toast },
        { provide: ExportService, useValue: exportService },
        { provide: AiUnifiedService, useValue: ai },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: convertToParamMap(initialQuery) },
            queryParams: queryParams$.asObservable(),
          },
        },
      ],
    }).compileComponents();

    router = TestBed.inject(Router);
    navigate = spyOn(router, 'navigate').and.resolveTo(true);
    fixture = TestBed.createComponent(TestPlanViewerComponent);
    component = fixture.componentInstance;
  }

  /** Abre el plan `plan-1` (detalle con HU-1 con un caso y HU-2 sin casos). */
  async function openPlan(): Promise<void> {
    await component.detail.selectTestPlan({ id: 'plan-1' });
  }

  function ids(list: { id?: string }[]): (string | undefined)[] {
    return list.map((item) => item.id);
  }

  beforeEach(async () => {
    spyOn(console, 'error');
    spyOn(console, 'warn');
    spyOn(window, 'scrollTo');
    await setup();
  });

  describe('carga de la lista de planes', () => {
    it('carga las cabeceras del usuario y pagina de 6 en 6', async () => {
      ports.testPlans.listHeaders.and.resolveTo(buildPlanHeaders(8));

      await component.ngOnInit();

      expect(ports.testPlans.listHeaders).toHaveBeenCalledWith(FAKE_USER_ID);
      expect(component.list.isLoading()).toBeFalse();
      expect(component.list.errorMessage()).toBe('');
      expect(component.list.totalPages()).toBe(2);
      expect(component.list.paginatedTestPlans().length).toBe(6);

      component.list.goToPage(component.list.currentPage() + 1);
      expect(component.list.currentPage()).toBe(2);
      expect(ids(component.list.paginatedTestPlans())).toEqual(['plan-7', 'plan-8']);
      expect(window.scrollTo).toHaveBeenCalled();

      component.list.goToPage(component.list.currentPage() + 1);
      expect(component.list.currentPage()).toBe(2);
      component.list.goToPage(component.list.currentPage() - 1);
      expect(component.list.currentPage()).toBe(1);
      component.list.goToPage(0);
      expect(component.list.currentPage()).toBe(1);
    });

    it('una lista vacía muestra el estado vacío, no un error', async () => {
      ports.testPlans.listHeaders.and.resolveTo([]);

      await component.ngOnInit();

      expect(component.list.errorMessage()).toBe('');
      expect(component.list.totalPages()).toBe(0);
      expect(component.list.pageNumbers()).toEqual([]);
    });

    it('si el puerto falla muestra el mensaje de error y deja de cargar', async () => {
      ports.testPlans.listHeaders.and.rejectWith(new Error('sin conexión'));

      await component.list.loadTestPlans();

      expect(component.list.errorMessage()).toBe(
        'No se pudieron cargar los planes de prueba. Revisa tu conexión e intenta de nuevo.',
      );
      expect(component.list.isLoading()).toBeFalse();
      expect(component.list.testPlans()).toEqual([]);
    });

    it('calcula los números de página con elipsis (-1) para planes y HUs', () => {
      expect(pageNumbers(3, 1)).toEqual([1, 2, 3]);
      expect(pageNumbers(4, 1)).toEqual([1, 2, 3, 4]);
      expect(pageNumbers(10, 1)).toEqual([1, 2, 3, 4, -1, 10]);
      expect(pageNumbers(10, 9)).toEqual([1, -1, 7, 8, 9, 10]);
      expect(pageNumbers(10, 5)).toEqual([1, -1, 4, 5, 6, -1, 10]);
      expect(pageNumbers(8, 2)).toEqual([1, 2, 3, 4, -1, 8]);
      expect(pageNumbers(8, 7)).toEqual([1, -1, 5, 6, 7, 8]);
      expect(pageNumbers(8, 4)).toEqual([1, -1, 3, 4, 5, -1, 8]);
    });
  });

  describe('búsqueda, filtros y selección', () => {
    beforeEach(async () => {
      ports.testPlans.listHeaders.and.resolveTo([
        {
          ...buildPlanHeader({ id: 'a', title: 'Plan Pagos', cell_name: ' Célula A ', main_sprint: null }),
          user_stories: [{ title: 'Transferir fondos', sprint: 'Sprint 9' }],
        } as any,
        buildPlanHeader({ id: 'b', title: 'Plan Créditos', cell_name: 'Célula B', main_sprint: 'Sprint 10' }),
      ]);
      await component.ngOnInit();
    });

    it('filtra por título, por HU, por sprint de HU y por célula', () => {
      component.list.search('pagos');
      expect(ids(component.list.filteredTestPlans())).toEqual(['a']);

      component.list.search('TRANSFERIR');
      expect(ids(component.list.filteredTestPlans())).toEqual(['a']);

      component.list.search('sprint 9');
      expect(ids(component.list.filteredTestPlans())).toEqual(['a']);

      component.list.search('');
      component.list.selectedCellFilter.set('Célula B');
      component.list.applyFilters();
      expect(ids(component.list.filteredTestPlans())).toEqual(['b']);

      expect(component.list.availableCells()).toEqual(['Célula A', 'Célula B']);
      expect(component.list.availableSprints()).toEqual(['Sprint 9', 'Sprint 10']);
    });

    it('filtra por el sprint de la cabecera o el de sus HU, y lo quita si ya no existe', async () => {
      component.list.selectedSprintFilter.set('Sprint 9');
      component.list.applyFilters();
      expect(ids(component.list.filteredTestPlans())).toEqual(['a']);

      component.list.selectedSprintFilter.set('Sprint 10');
      component.list.applyFilters();
      expect(component.list.selectedSprintFilter()).toBe('Sprint 10');
      expect(ids(component.list.filteredTestPlans())).toEqual(['b']);

      ports.testPlans.listHeaders.and.resolveTo([buildPlanHeader({ id: 'c', main_sprint: 'Sprint 11' })]);
      await component.list.loadTestPlans();
      expect(component.list.selectedSprintFilter()).toBe('all');
      expect(ids(component.list.filteredTestPlans())).toEqual(['c']);
    });

    it('COMPORTAMIENTO ACTUAL: la búsqueda no recorta los espacios del texto buscado', () => {
      component.list.search(' pagos ');

      // COMPORTAMIENTO ACTUAL: solo se usa trim() para saber si hay búsqueda; se compara con espacios.
      expect(component.list.filteredTestPlans()).toEqual([]);
    });

    it('gestiona la selección de planes visibles y la poda al filtrar', () => {
      const [a, b] = component.list.testPlans();
      component.list.onPlanSelectionChange(a, true);
      component.list.onPlanSelectionChange(a, true);
      expect(component.list.selectedPlanIds()).toEqual(['a']);
      expect(component.list.isPlanSelected(a)).toBeTrue();
      expect(component.list.isPlanSelected({})).toBeFalse();
      expect(component.list.allVisibleSelected()).toBeFalse();

      component.list.onToggleSelectAllVisible(true);
      expect(component.list.allVisibleSelected()).toBeTrue();
      expect(component.list.selectedPlanIds()).toEqual(['a', 'b']);

      component.list.search('créditos');
      expect(component.list.selectedPlanIds()).toEqual(['b']);

      component.list.onToggleSelectAllVisible(false);
      expect(component.list.selectedPlanIds()).toEqual([]);
      component.list.onPlanSelectionChange(b, true);
      component.list.onPlanSelectionChange(b, false);
      expect(component.list.selectedPlanIds()).toEqual([]);
      component.list.onPlanSelectionChange(b, true);
      component.list.clearSelection();
      expect(component.list.selectedPlanIds()).toEqual([]);
    });
  });

  describe('helpers puros', () => {
    it('getMainSprint prioriza main_sprint, luego el sprint más frecuente y si no "Sin Sprint"', () => {
      expect(mainSprint({ main_sprint: 'Sprint 3' } as any)).toBe('Sprint 3');
      expect(mainSprint({ user_stories: [{ sprint: 'S1' }, { sprint: 'S2' }, { sprint: 'S2' }] } as any)).toBe('S2');
      // COMPORTAMIENTO ACTUAL: ante empate gana el último sprint encontrado.
      expect(mainSprint({ user_stories: [{ sprint: 'S1' }, { sprint: 'S2' }] } as any)).toBe('S2');
      expect(mainSprint({ user_stories: [] } as any)).toBe('Sin Sprint');
      expect(mainSprint({})).toBe('Sin Sprint');
    });

    it('cuenta HUs, casos y pasos usando los agregados de la vista o las relaciones', () => {
      const withCounts = { user_stories_count: 4, test_cases_count: 9, test_case_steps_count: 30 } as any;
      expect(userStoriesCount(withCounts)).toBe(4);
      expect(testCaseCount(withCounts)).toBe(9);
      expect(stepsCount(withCounts)).toBe(30);

      const withRelations = buildFullTestPlan();
      expect(userStoriesCount(withRelations)).toBe(2);
      expect(testCaseCount(withRelations)).toBe(1);
      expect(stepsCount(withRelations)).toBe(2);
      expect(userStoriesCount({})).toBe(0);
      expect(testCaseCount({})).toBe(0);
      expect(stepsCount({})).toBe(0);
    });

    it('formatea fechas y textos', () => {
      expect(formatDate(undefined)).toBe('N/A');
      expect(formatDate('2026-03-15T12:00:00Z')).toBe('15/03/2026');
      expect(formatDateTime(undefined)).toBe('N/A');
      expect(formatDateTime('2026-03-15T12:00:00Z')).toContain('marzo de 2026');
      expect(capitalizeWords(undefined)).toBe('');
      // COMPORTAMIENTO ACTUAL: pese al nombre, deja la primera palabra en minúscula y capitaliza las demás.
      expect(capitalizeWords('HOLA MUNDO-test')).toBe('Hola Mundo-Test');
      expect(component.hus.techniqueOf(buildHuData())).toBe('Automática');
      expect(component.hus.techniqueOf(buildHuData({ originalInput: {} as any }))).toBe('N/A');
      expect(component.hus.trackHuById(3, buildHuData({ id: 'HU-9' }))).toBe('HU-9-3');
      expect(component.hus.trackHuById(3, buildHuData({ dbUuid: 'uuid-9' }))).toBe('uuid-9');
    });
  });

  describe('abrir un plan', () => {
    it('carga el detalle, y mapea las HUs', async () => {
      await openPlan();

      expect(ports.testPlans.getById).toHaveBeenCalledWith('plan-1', FAKE_USER_ID);
      expect(ports.testPlans.getRiskStrategy).not.toHaveBeenCalled();
      expect(component.list.isLoading()).toBeFalse();
      expect(component.plan.title()).toBe('Plan de pagos');
      expect(component.plan.sections().repository_link).toBe('https://dev.azure.com/org/proyecto/_testPlans');
      expect(component.plan.sections().strategy).toBe('Pruebas funcionales manuales');
      expect(component.plan.sections().team).toBe('QA: Ana');
      expect(component.plan.huList().map((hu) => [hu.id, hu.dbUuid, hu.testCasesCount])).toEqual([
        ['HU-1', 'us-uuid-1', 1],
        ['HU-2', 'us-uuid-2', 0],
      ]);
      expect(component.plan.huList()[0].detailedTestCases![0].steps.map((s) => s.accion)).toEqual([
        'Ingresar al módulo de pagos',
        'Confirmar pago',
      ]);
    });

    it('con ?id= abre el detalle directo, carga la lista por detrás y reacciona a cambios de id', async () => {
      TestBed.resetTestingModule();
      await setup({ id: 'plan-1' });
      ports.testPlans.listHeaders.and.resolveTo(buildPlanHeaders(2));

      await component.ngOnInit();

      expect(component.list.selectedTestPlan()?.id).toBe('plan-1');
      expect(ports.testPlans.listHeaders).toHaveBeenCalled();

      const select = spyOn(component.detail, 'selectTestPlan').and.resolveTo();
      queryParams$.next({ id: 'plan-1' });
      expect(select).not.toHaveBeenCalled();
      queryParams$.next({ id: 'plan-2' });
      expect(select).toHaveBeenCalledWith(component.list.testPlans()[1]);
      queryParams$.next({ id: 'plan-99' });
      expect(select).toHaveBeenCalledWith({ id: 'plan-99' });
    });

    it('COMPORTAMIENTO ACTUAL: si getById falla no se usa la cabecera parcial y se informa error', async () => {
      ports.testPlans.getById.and.rejectWith(new Error('timeout'));

      await component.detail.selectTestPlan(buildPlanHeader());

      // COMPORTAMIENTO ACTUAL: DatabaseService.getTestPlanById devuelve null ante error,
      // así que el .catch del componente (que usaría la cabecera) nunca se ejecuta.
      expect(component.list.selectedTestPlan()).toBeNull();
      expect(toast.error).toHaveBeenCalledWith('No se pudo cargar el detalle del plan de pruebas.');
      expect(component.list.isLoading()).toBeFalse();
    });

    it('al reabrir muestra al instante la versión en caché y luego la actualiza', async () => {
      await openPlan();
      let resolveFresh!: (value: any) => void;
      ports.testPlans.getById.and.returnValue(new Promise((resolve) => (resolveFresh = resolve)));

      const pending = component.detail.selectTestPlan({ id: 'plan-1' });

      expect(component.list.isLoading()).toBeFalse();
      expect(component.plan.title()).toBe('Plan de pagos');
      resolveFresh(buildFullTestPlan({ title: 'Plan renombrado' }));
      await pending;
      expect(component.plan.title()).toBe('Plan renombrado');
    });

    it('recarga el plan abierto al volver a navegar a la ruta', async () => {
      await component.ngOnInit();
      await openPlan();
      ports.testPlans.getById.and.callFake(async () => buildFullTestPlan({ user_stories: [buildDbUserStory()] }));

      await router.navigateByUrl('/');
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(ports.testPlans.getById).toHaveBeenCalledTimes(2);
      expect(component.plan.huList().length).toBe(1);
    });

    it('volver a la lista limpia el detalle y las navegaciones usan el plan abierto', async () => {
      component.openPreview();
      component.hus.addNewHU();
      component.openGeneralSectionsView();
      component.openRiskStrategyView();
      await component.hus.openHUScenarios(buildHuData());
      expect(toast.warning).toHaveBeenCalledTimes(5);
      expect(toast.warning).toHaveBeenCalledWith('No hay un plan de pruebas seleccionado.');
      expect(navigate).not.toHaveBeenCalled();

      await openPlan();
      component.goToCurrentDetail();
      expect(navigate).toHaveBeenCalledWith(['/viewer'], { queryParams: { id: 'plan-1' } });
      component.openPreview();
      expect(navigate).toHaveBeenCalledWith(['/preview', 'plan-1']);
      component.openGeneralSectionsView();
      expect(navigate).toHaveBeenCalledWith(['/viewer/general-sections', 'plan-1'], {
        state: { testPlanTitle: 'Plan de pagos' },
      });
      component.openRiskStrategyView();
      expect(navigate).toHaveBeenCalledWith(['/viewer/risk-strategy', 'plan-1'], {
        state: { testPlanTitle: 'Plan de pagos' },
      });
      component.hus.addNewHU();
      const generatorState = navigate.calls.mostRecent().args[1].state;
      expect(generatorState.appendToTestPlanId).toBe('plan-1');
      expect(generatorState.cellName).toBe('Célula Pagos');
      expect(generatorState.initialSprint).toBe('Sprint 10');

      component.detail.close();
      expect(component.list.selectedTestPlan()).toBeNull();
      expect(component.plan.huList()).toEqual([]);
      expect(component.hus.paginatedHuList()).toEqual([]);
    });

    it('carga los casos de la HU desde BD antes de abrir sus escenarios cuando no vienen en memoria', async () => {
      await openPlan();
      ports.userStories.getWithTestCases.and.resolveTo(buildDbUserStory({ id: 'us-uuid-9', custom_id: 'HU-9' }));
      const lazyHu: HUData = buildHuData({ id: 'HU-9', dbUuid: 'us-uuid-9', testCasesCount: 2, detailedTestCases: [] });

      await component.hus.openHUScenarios(lazyHu, new MouseEvent('click'));

      expect(ports.userStories.getWithTestCases).toHaveBeenCalledWith('us-uuid-9');
      const [commands, extras] = navigate.calls.mostRecent().args;
      expect(commands).toEqual(['/viewer/hu-scenarios']);
      expect(extras.queryParams).toEqual({ huId: 'us-uuid-9', testPlanId: 'plan-1' });
      expect(extras.state.hu.detailedTestCases.length).toBe(1);
      expect(extras.state.testPlanTitle).toBe('Plan de pagos');
      expect(component.list.isLoading()).toBeFalse();

      await component.hus.openHUScenarios(component.plan.huList()[0], new MouseEvent('click'));
      expect(navigate.calls.mostRecent().args[1].queryParams).toEqual({ huId: 'us-uuid-1', testPlanId: 'plan-1' });
    });
  });

  describe('HUs del plan abierto', () => {
    it('selecciona, expande y pagina las HUs de 5 en 5', async () => {
      await openPlan();
      const [hu1, hu2] = component.plan.huList();

      component.hus.onHuSelectionChange(hu1, true);
      expect(component.hus.isHuSelected(hu1)).toBeTrue();
      expect(component.hus.allVisibleSelected()).toBeFalse();
      component.hus.onToggleSelectAllVisible(true);
      expect(component.hus.allVisibleSelected()).toBeTrue();
      component.hus.onToggleSelectAllVisible(false);
      component.hus.onHuSelectionChange(hu2, true);
      component.hus.onHuSelectionChange(hu2, false);
      expect(component.hus.selectedHuIds()).toEqual([]);

      component.plan.huList.set(Array.from({ length: 7 }, (_, i) => buildHuData({ id: `HU-${i + 1}` })));
      expect(component.hus.totalPages()).toBe(2);
      component.hus.goToPage(component.hus.currentPage() + 1);
      expect(component.hus.paginatedHuList().map((hu) => hu.id)).toEqual(['HU-6', 'HU-7']);
      component.hus.goToPage(component.hus.currentPage() + 1);
      expect(component.hus.currentPage()).toBe(2);
      component.hus.goToPage(component.hus.currentPage() - 1);
      expect(component.hus.currentPage()).toBe(1);

      component.plan.huList.set([]);
      expect(component.hus.currentPage()).toBe(1);
      expect(component.hus.paginatedHuList()).toEqual([]);
    });

    it('al borrar una HU guarda las demás con sus casos y pasos', async () => {
      await component.ngOnInit();
      await openPlan();
      component.hus.onHuSelectionChange(component.plan.huList()[1], true);
      component.hus.requestDeleteSelected();
      await component.hus.onConfirmDelete();

      const [planId, , stories] = ports.userStories.syncPlanUserStories.calls.mostRecent().args;
      expect(planId).toBe('plan-1');
      expect(stories.map((us) => [us.id, us.custom_id, us.position])).toEqual([['us-uuid-1', 'HU-1', 0]]);
      expect(stories[0].test_cases![0].test_case_steps!.map((step) => [step.step_number, step.action])).toEqual([
        [1, 'Ingresar al módulo de pagos'],
        [2, 'Confirmar pago'],
      ]);
    });

    it('borra una HU: la quita de la vista, sincroniza la BD y refresca la cabecera', async () => {
      const huSync = TestBed.inject(HuSyncService);
      spyOn(huSync, 'invalidateHu');
      await component.ngOnInit();
      await openPlan();

      component.hus.requestDeleteSelected();
      expect(toast.warning).toHaveBeenCalledWith('Selecciona al menos una HU para borrar');

      component.hus.onHuSelectionChange(component.plan.huList()[0], true);
      component.hus.requestDeleteSelected();
      expect(component.hus.isDeleteModalOpen()).toBeTrue();
      expect(component.hus.deleteModalMessage()).toBe(
        '¿Deseas borrar la HU "HU-1: Pagar factura"?\n\nEsta acción eliminará también sus casos y pasos.',
      );

      await component.hus.onConfirmDelete();

      expect(component.hus.isDeleteModalOpen()).toBeFalse();
      expect(component.plan.huList().map((hu) => hu.id)).toEqual(['HU-2']);
      expect(component.list.selectedTestPlan()!.user_stories!.map((us) => us.id)).toEqual(['us-uuid-2']);
      expect(huSync.invalidateHu).toHaveBeenCalledWith('HU-1');
      const synced = ports.userStories.syncPlanUserStories.calls.mostRecent().args;
      expect(synced[0]).toBe('plan-1');
      expect(synced[2].map((us) => us.custom_id)).toEqual(['HU-2']);
      expect(ports.testPlans.getHeaderById).toHaveBeenCalledWith('plan-1', FAKE_USER_ID);
      expect(toast.update).toHaveBeenCalledWith('toast-1', {
        type: 'success',
        message: 'HU "HU-1" borrada correctamente',
        duration: 4000,
      });
    });

    it('si falla el borrado de varias HUs revierte la vista y avisa', async () => {
      await openPlan();
      ports.userStories.syncPlanUserStories.and.rejectWith(new Error('RLS'));
      component.hus.onToggleSelectAllVisible(true);

      component.hus.requestDeleteSelected();
      expect(component.hus.deleteModalMessage()).toContain('¿Deseas borrar 2 HUs seleccionadas?');
      await component.hus.onConfirmDelete();

      expect(component.plan.huList().map((hu) => hu.id)).toEqual(['HU-1', 'HU-2']);
      expect(component.hus.selectedHuIds()).toEqual(['HU-1', 'HU-2']);
      expect(component.list.selectedTestPlan()!.user_stories!.length).toBe(2);
      expect(toast.update).toHaveBeenCalledWith('toast-1', {
        type: 'error',
        message: 'No se pudieron borrar las HUs en base de datos',
        duration: 5000,
      });

      component.hus.closeDeleteModal();
      expect(component.hus.husToDelete()).toEqual([]);
    });
  });

  describe('eliminar planes', () => {
    beforeEach(async () => {
      ports.testPlans.listHeaders.and.resolveTo(buildPlanHeaders(3));
      await component.ngOnInit();
    });

    it('pide confirmación, borra el plan y recarga la lista', async () => {
      component.list.onPlanSelectionChange(component.list.testPlans()[1], true);
      component.list.deleteSelectedPlans();
      expect(component.list.isDeleteModalOpen()).toBeTrue();
      expect(component.list.deleteModalMessage()).toBe(
        '¿Estás seguro de eliminar "Plan 2"?\n\nEsta acción no se puede deshacer.',
      );

      component.list.closeDeleteModal();
      expect(component.list.isDeleteModalOpen()).toBeFalse();
      await component.list.onConfirmDelete();
      expect(ports.testPlans.delete).not.toHaveBeenCalled();

      component.list.deleteSelectedPlans();
      ports.testPlans.listHeaders.and.resolveTo([buildPlanHeader({ id: 'plan-1' }), buildPlanHeader({ id: 'plan-3' })]);

      await component.list.onConfirmDelete();

      expect(ports.testPlans.delete).toHaveBeenCalledOnceWith('plan-2', FAKE_USER_ID);
      expect(toast.loading).toHaveBeenCalledWith('Eliminando test plan...');
      expect(toast.dismiss).toHaveBeenCalledWith('toast-1');
      expect(toast.success).toHaveBeenCalledWith('Test plan eliminado exitosamente');
      expect(ids(component.list.testPlans())).toEqual(['plan-1', 'plan-3']);
    });

    it('borrado múltiple con un fallo parcial recarga la lista y avisa', async () => {
      component.list.deleteSelectedPlans();
      expect(toast.warning).toHaveBeenCalledWith('Selecciona al menos un registro para eliminar');

      component.list.onPlanSelectionChange(component.list.testPlans()[0], true);
      component.list.onPlanSelectionChange(component.list.testPlans()[2], true);
      component.list.deleteSelectedPlans();
      expect(component.list.testPlansToDelete().length).toBe(2);
      expect(component.list.deleteModalMessage()).toBe(
        '¿Estás seguro de eliminar 2 test plans?\n\nEsta acción no se puede deshacer.',
      );
      ports.testPlans.delete.and.callFake(async (id: string) => {
        if (id === 'plan-3') throw new Error('RLS');
      });
      ports.testPlans.listHeaders.and.resolveTo([buildPlanHeader({ id: 'plan-2' }), buildPlanHeader({ id: 'plan-3' })]);

      await component.list.onConfirmDelete();

      expect(ports.testPlans.delete.calls.allArgs()).toEqual([
        ['plan-1', FAKE_USER_ID],
        ['plan-3', FAKE_USER_ID],
      ]);
      expect(toast.loading).toHaveBeenCalledWith('Eliminando 2 test plans...');
      expect(toast.warning).toHaveBeenCalledWith('Se eliminaron 1 de 2 test plans. Revisa permisos/políticas en BD.');
      expect(ids(component.list.testPlans())).toEqual(['plan-2', 'plan-3']);
      expect(component.list.selectedPlanIds()).toEqual(['plan-3']);
    });

    it('con un único seleccionado usa el borrado individual y valida que haya id', async () => {
      component.list.onPlanSelectionChange(component.list.testPlans()[0], true);
      component.list.deleteSelectedPlans();
      expect(component.list.testPlansToDelete()).toEqual([component.list.testPlans()[0]]);

      component.list.askDelete([{ title: 'Sin id' }]);
      await component.list.onConfirmDelete();
      expect(toast.error).toHaveBeenCalledWith('No se encontró un ID válido para eliminar');
      expect(ports.testPlans.delete).not.toHaveBeenCalled();
    });
  });
});
