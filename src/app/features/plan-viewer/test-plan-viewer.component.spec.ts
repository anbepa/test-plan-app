import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { ExportService } from '@core/export/export.service';
import { HuSyncService } from '@core/services/hu-sync.service';
import { ToastService } from '@core/services/toast.service';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import { HUData } from '@shared/models/hu-data.model';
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
    exportService = jasmine.createSpyObj<ExportService>('ExportService', ['exportToDOCX', 'exportToHTML']);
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
    await component.selectTestPlan({ id: 'plan-1' });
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
      expect(component.isLoading).toBeFalse();
      expect(component.errorMessage).toBe('');
      expect(component.totalPages).toBe(2);
      expect(component.paginatedTestPlans.length).toBe(6);

      component.nextPage();
      expect(component.currentPage).toBe(2);
      expect(ids(component.paginatedTestPlans)).toEqual(['plan-7', 'plan-8']);
      expect(window.scrollTo).toHaveBeenCalled();

      component.nextPage();
      expect(component.currentPage).toBe(2);
      component.previousPage();
      expect(component.currentPage).toBe(1);
      component.goToPage(0);
      expect(component.currentPage).toBe(1);
    });

    it('COMPORTAMIENTO ACTUAL: una lista vacía se informa como errorMessage', async () => {
      ports.testPlans.listHeaders.and.resolveTo([]);

      await component.ngOnInit();

      // COMPORTAMIENTO ACTUAL: la lista vacía no es un error, pero se guarda en errorMessage
      // y por eso el estado vacío de la plantilla (que exige !errorMessage) nunca se muestra.
      expect(component.errorMessage).toBe('No hay test plans guardados en la base de datos.');
      expect(component.totalPages).toBe(0);
      expect(component.getPageNumbers()).toEqual([]);
    });

    it('si el puerto falla muestra el mensaje de error y deja de cargar', async () => {
      ports.testPlans.listHeaders.and.rejectWith(new Error('sin conexión'));

      await component.loadTestPlans();

      expect(component.errorMessage).toBe('Error al cargar los test plans. Verifica la consola para más detalles.');
      expect(component.isLoading).toBeFalse();
      expect(component.testPlans).toEqual([]);
    });

    it('calcula los números de página con elipsis (-1) para planes y HUs', () => {
      component.totalPages = 3;
      expect(component.getPageNumbers()).toEqual([1, 2, 3]);
      component.totalPages = 10;
      component.currentPage = 1;
      expect(component.getPageNumbers()).toEqual([1, 2, 3, 4, -1, 10]);
      component.currentPage = 9;
      expect(component.getPageNumbers()).toEqual([1, -1, 7, 8, 9, 10]);
      component.currentPage = 5;
      expect(component.getPageNumbers()).toEqual([1, -1, 4, 5, 6, -1, 10]);

      component.huTotalPages = 4;
      expect(component.getHuPageNumbers()).toEqual([1, 2, 3, 4]);
      component.huTotalPages = 8;
      component.huCurrentPage = 2;
      expect(component.getHuPageNumbers()).toEqual([1, 2, 3, 4, -1, 8]);
      component.huCurrentPage = 7;
      expect(component.getHuPageNumbers()).toEqual([1, -1, 5, 6, 7, 8]);
      component.huCurrentPage = 4;
      expect(component.getHuPageNumbers()).toEqual([1, -1, 3, 4, 5, -1, 8]);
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
      component.searchQuery = 'pagos';
      component.onSearchChange();
      expect(ids(component.filteredTestPlans)).toEqual(['a']);

      component.searchQuery = 'TRANSFERIR';
      component.onSearchChange();
      expect(ids(component.filteredTestPlans)).toEqual(['a']);

      component.searchQuery = 'sprint 9';
      component.onSearchChange();
      expect(ids(component.filteredTestPlans)).toEqual(['a']);

      component.searchQuery = '';
      component.selectedCellFilter = 'Célula B';
      component.onCellFilterChange();
      expect(ids(component.filteredTestPlans)).toEqual(['b']);

      expect(component.getAvailableCells()).toEqual(['Célula A', 'Célula B']);
      expect(component.getAvailableSprints()).toEqual(['Sprint 9', 'Sprint 10']);
    });

    it('COMPORTAMIENTO ACTUAL: el filtro de sprint solo sobrevive si el sprint aparece en user_stories', () => {
      component.selectedSprintFilter = 'Sprint 9';
      component.onSprintFilterChange();
      expect(component.selectedSprintFilter).toBe('Sprint 9');
      expect(ids(component.filteredTestPlans)).toEqual(['a']);

      // COMPORTAMIENTO ACTUAL: 'Sprint 10' se ofrece en el desplegable (main_sprint de la cabecera),
      // pero como ningún plan lo trae en user_stories el filtro se reinicia a 'all'.
      component.selectedSprintFilter = 'Sprint 10';
      component.onSprintFilterChange();
      expect(component.selectedSprintFilter).toBe('all');
      expect(ids(component.filteredTestPlans)).toEqual(['a', 'b']);
    });

    it('COMPORTAMIENTO ACTUAL: la búsqueda no recorta los espacios del texto buscado', () => {
      component.searchQuery = ' pagos ';
      component.onSearchChange();

      // COMPORTAMIENTO ACTUAL: solo se usa trim() para saber si hay búsqueda; se compara con espacios.
      expect(component.filteredTestPlans).toEqual([]);
    });

    it('gestiona la selección de planes visibles y la poda al filtrar', () => {
      const [a, b] = component.testPlans;
      component.onPlanSelectionChange(a, true);
      component.onPlanSelectionChange(a, true);
      expect(component.selectedPlanIds).toEqual(['a']);
      expect(component.isPlanSelected(a)).toBeTrue();
      expect(component.isPlanSelected({})).toBeFalse();
      expect(component.areAllVisiblePlansSelected()).toBeFalse();

      component.onToggleSelectAllVisible(true);
      expect(component.areAllVisiblePlansSelected()).toBeTrue();
      expect(ids(component.getSelectedPlans())).toEqual(['a', 'b']);

      component.viewSelectedPlan();
      expect(toast.warning).toHaveBeenCalledWith('Selecciona un solo registro para ver detalle');

      component.searchQuery = 'créditos';
      component.onSearchChange();
      expect(component.selectedPlanIds).toEqual(['b']);

      component.onToggleSelectAllVisible(false);
      expect(component.selectedPlanIds).toEqual([]);
      component.onPlanSelectionChange(b, true);
      component.onPlanSelectionChange(b, false);
      expect(component.selectedPlanIds).toEqual([]);
      component.onPlanSelectionChange(b, true);
      component.clearSelection();
      expect(component.selectedPlanIds).toEqual([]);
    });
  });

  describe('helpers puros', () => {
    it('getMainSprint prioriza main_sprint, luego el sprint más frecuente y si no "Sin Sprint"', () => {
      expect(component.getMainSprint({ main_sprint: 'Sprint 3' } as any)).toBe('Sprint 3');
      expect(
        component.getMainSprint({ user_stories: [{ sprint: 'S1' }, { sprint: 'S2' }, { sprint: 'S2' }] } as any),
      ).toBe('S2');
      // COMPORTAMIENTO ACTUAL: ante empate gana el último sprint encontrado.
      expect(component.getMainSprint({ user_stories: [{ sprint: 'S1' }, { sprint: 'S2' }] } as any)).toBe('S2');
      expect(component.getMainSprint({ user_stories: [] } as any)).toBe('Sin Sprint');
      expect(component.getMainSprint({})).toBe('Sin Sprint');
    });

    it('COMPORTAMIENTO ACTUAL: agrupa por sprint con orden alfabético descendente y "Sin Sprint" al final', () => {
      component.paginatedTestPlans = [
        { id: '1', main_sprint: 'Sprint 10' } as any,
        { id: '2', user_stories: [] },
        { id: '3', main_sprint: 'Sprint 9' } as any,
        { id: '4', main_sprint: 'Sprint 10' } as any,
      ];

      const groups = component.getGroupedTestPlans();

      // COMPORTAMIENTO ACTUAL: orden por texto (no numérico): 'Sprint 9' queda antes que 'Sprint 10'.
      expect(groups.map((g) => g.sprint)).toEqual(['Sprint 9', 'Sprint 10', 'Sin Sprint']);
      expect(ids(groups[1].plans)).toEqual(['1', '4']);
    });

    it('cuenta HUs, casos y pasos usando los agregados de la vista o las relaciones', () => {
      const withCounts = { user_stories_count: 4, test_cases_count: 9, test_case_steps_count: 30 } as any;
      expect(component.getUserStoriesCount(withCounts)).toBe(4);
      expect(component.getTestCaseCount(withCounts)).toBe(9);
      expect(component.getTotalStepsCount(withCounts)).toBe(30);

      const withRelations = buildFullTestPlan();
      expect(component.getUserStoriesCount(withRelations)).toBe(2);
      expect(component.getTestCaseCount(withRelations)).toBe(1);
      expect(component.getTotalStepsCount(withRelations)).toBe(2);
      expect(component.getUserStoriesCount({})).toBe(0);
      expect(component.getTestCaseCount({})).toBe(0);
      expect(component.getTotalStepsCount({})).toBe(0);
    });

    it('formatea fechas y textos', () => {
      expect(component.formatDate(undefined)).toBe('N/A');
      expect(component.formatDate('2026-03-15T12:00:00Z')).toBe('15/03/2026');
      expect(component.getFullDateTime(undefined)).toBe('N/A');
      expect(component.getFullDateTime('2026-03-15T12:00:00Z')).toContain('marzo de 2026');
      expect(component.toSentenceCase(undefined)).toBe('');
      // COMPORTAMIENTO ACTUAL: pese al nombre, deja la primera palabra en minúscula y capitaliza las demás.
      expect(component.toSentenceCase('HOLA MUNDO-test')).toBe('hola Mundo-Test');
      expect(component.getHuTechnique(buildHuData())).toBe('Automática');
      expect(component.getHuTechnique(buildHuData({ originalInput: {} as any }))).toBe('N/A');
      expect(component.trackHuById(3, buildHuData({ id: 'HU-9' }))).toBe('HU-9-3');
      expect(component.trackHuById(3, buildHuData({ dbUuid: 'uuid-9' }))).toBe('uuid-9');
    });
  });

  describe('abrir un plan', () => {
    it('carga el detalle, mapea las HUs y normaliza el riesgo guardado', async () => {
      ports.testPlans.getRiskStrategy.and.resolveTo({
        test_plan_id: 'plan-1',
        risk_data: {
          probabilidadDe: ' Caída del servicio ',
          impacto: '4 - Alto',
          positiveScenarios: ['HU-1 - Pago exitoso', '  '],
          alternateScenarios: 'no es lista',
        },
      });

      await openPlan();

      expect(ports.testPlans.getById).toHaveBeenCalledWith('plan-1', FAKE_USER_ID);
      expect(ports.testPlans.getRiskStrategy).toHaveBeenCalledWith('plan-1');
      expect(component.isLoading).toBeFalse();
      expect(component.testPlanTitle).toBe('Plan de pagos');
      expect(component.repositoryLink).toBe('https://dev.azure.com/org/proyecto/_testPlans');
      expect(component.strategyContent).toBe('Pruebas funcionales manuales');
      expect(component.teamContent).toBe('QA: Ana');
      expect(component.huList.map((hu) => [hu.id, hu.dbUuid, hu.testCasesCount])).toEqual([
        ['HU-1', 'us-uuid-1', 1],
        ['HU-2', 'us-uuid-2', 0],
      ]);
      expect(component.huList[0].detailedTestCases![0].steps.map((s) => s.accion)).toEqual([
        'Ingresar al módulo de pagos',
        'Confirmar pago',
      ]);
      expect(component.riskScenarioOptions).toEqual(['HU-1 - Pago exitoso']);
      expect(component.riskStrategyData).toEqual({
        probabilidadDe: 'Caída del servicio',
        puedeOcurrir: '',
        loQuePodriaOcasionar: '',
        impacto: '4 - Alto',
        probabilidad: '',
        positiveScenarios: ['HU-1 - Pago exitoso', ''],
        alternateScenarios: [''],
      });
    });

    it('con ?id= abre el detalle directo, carga la lista por detrás y reacciona a cambios de id', async () => {
      TestBed.resetTestingModule();
      await setup({ id: 'plan-1' });
      ports.testPlans.listHeaders.and.resolveTo(buildPlanHeaders(2));

      await component.ngOnInit();

      expect(component.selectedTestPlan?.id).toBe('plan-1');
      expect(ports.testPlans.listHeaders).toHaveBeenCalled();

      const select = spyOn(component, 'selectTestPlan').and.resolveTo();
      queryParams$.next({ id: 'plan-1' });
      expect(select).not.toHaveBeenCalled();
      queryParams$.next({ id: 'plan-2' });
      expect(select).toHaveBeenCalledWith(component.testPlans[1]);
      queryParams$.next({ id: 'plan-99' });
      expect(select).toHaveBeenCalledWith({ id: 'plan-99' });
    });

    it('COMPORTAMIENTO ACTUAL: si getById falla no se usa la cabecera parcial y se informa error', async () => {
      ports.testPlans.getById.and.rejectWith(new Error('timeout'));

      await component.selectTestPlan(buildPlanHeader());

      // COMPORTAMIENTO ACTUAL: DatabaseService.getTestPlanById devuelve null ante error,
      // así que el .catch del componente (que usaría la cabecera) nunca se ejecuta.
      expect(component.selectedTestPlan).toBeNull();
      expect(toast.error).toHaveBeenCalledWith('No se pudo cargar el detalle del plan de pruebas.');
      expect(component.isLoading).toBeFalse();
    });

    it('al reabrir muestra al instante la versión en caché y luego la actualiza', async () => {
      await openPlan();
      let resolveFresh!: (value: any) => void;
      ports.testPlans.getById.and.returnValue(new Promise((resolve) => (resolveFresh = resolve)));

      const pending = component.selectTestPlan({ id: 'plan-1' });

      expect(component.isLoading).toBeFalse();
      expect(component.testPlanTitle).toBe('Plan de pagos');
      resolveFresh(buildFullTestPlan({ title: 'Plan renombrado' }));
      await pending;
      expect(component.testPlanTitle).toBe('Plan renombrado');
    });

    it('recarga el plan abierto al volver a navegar a la ruta', async () => {
      await component.ngOnInit();
      await openPlan();
      ports.testPlans.getById.and.callFake(async () => buildFullTestPlan({ user_stories: [buildDbUserStory()] }));

      await router.navigateByUrl('/');
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(ports.testPlans.getById).toHaveBeenCalledTimes(2);
      expect(component.huList.length).toBe(1);
    });

    it('volver a la lista limpia el detalle y las navegaciones usan el plan abierto', async () => {
      component.openPreview();
      component.addNewHU();
      component.openGeneralSectionsView();
      component.openRiskStrategyView();
      await component.openHUScenarios(buildHuData());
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
      component.addNewHU();
      const generatorState = navigate.calls.mostRecent().args[1].state;
      expect(generatorState.appendToTestPlanId).toBe('plan-1');
      expect(generatorState.cellName).toBe('Célula Pagos');
      expect(generatorState.initialSprint).toBe('Sprint 10');

      component.backToList();
      expect(component.selectedTestPlan).toBeNull();
      expect(component.huList).toEqual([]);
      expect(component.paginatedHuList).toEqual([]);
      expect(component.riskScenarioOptions).toEqual([]);
    });

    it('carga los casos de la HU desde BD antes de abrir sus escenarios cuando no vienen en memoria', async () => {
      await openPlan();
      ports.userStories.getWithTestCases.and.resolveTo(buildDbUserStory({ id: 'us-uuid-9', custom_id: 'HU-9' }));
      const lazyHu: HUData = buildHuData({ id: 'HU-9', dbUuid: 'us-uuid-9', testCasesCount: 2, detailedTestCases: [] });

      await component.openHUScenarios(lazyHu, new MouseEvent('click'));

      expect(ports.userStories.getWithTestCases).toHaveBeenCalledWith('us-uuid-9');
      const [commands, extras] = navigate.calls.mostRecent().args;
      expect(commands).toEqual(['/viewer/hu-scenarios']);
      expect(extras.queryParams).toEqual({ huId: 'us-uuid-9', testPlanId: 'plan-1' });
      expect(extras.state.hu.detailedTestCases.length).toBe(1);
      expect(extras.state.testPlanTitle).toBe('Plan de pagos');
      expect(component.isLoading).toBeFalse();

      await component.showSelectedHUScenarios();
      expect(toast.warning).toHaveBeenCalledWith('Selecciona una HU para ver escenarios de prueba');
      component.onHuSelectionChange(component.huList[0], true);
      await component.showSelectedHUScenarios();
      expect(navigate.calls.mostRecent().args[1].queryParams).toEqual({ huId: 'us-uuid-1', testPlanId: 'plan-1' });

      await component.openEditModal(component.huList[0]);
      expect(navigate).toHaveBeenCalledWith(['/refiner'], {
        state: { hu: component.huList[0], testPlanId: 'plan-1' },
      });
    });
  });

  describe('HUs del plan abierto', () => {
    it('selecciona, expande y pagina las HUs de 5 en 5', async () => {
      await openPlan();
      const [hu1, hu2] = component.huList;

      component.onHuSelectionChange(hu1, true);
      expect(component.isHuSelected(hu1)).toBeTrue();
      expect(component.canViewSelectedScenarios()).toBeTrue();
      expect(component.areAllVisibleHusSelected()).toBeFalse();
      component.onToggleSelectAllVisibleHus(true);
      expect(component.areAllVisibleHusSelected()).toBeTrue();
      expect(component.canViewSelectedScenarios()).toBeFalse();
      expect(component.canDeleteSelectedHu()).toBeTrue();
      component.onToggleSelectAllVisibleHus(false);
      expect(component.canDeleteSelectedHu()).toBeFalse();
      component.onHuSelectionChange(hu2, true);
      component.onHuSelectionChange(hu2, false);
      expect(component.getSelectedHus()).toEqual([]);

      component.toggleHUExpansion(hu1);
      component.toggleHUExpansion(hu2);
      expect([hu1.isExpanded, hu2.isExpanded]).toEqual([false, true]);

      const click = new MouseEvent('click');
      component.toggleHuActionsMenu(hu1, 0, click);
      expect(component.isHuActionsMenuOpen(hu1, 0)).toBeTrue();
      component.onDocumentClick();
      expect(component.isHuActionsMenuOpen(hu1, 0)).toBeFalse();

      component.toggleEdit(hu1, 'scope');
      expect(hu1.editingScope).toBeTrue();
      expect(hu1.isScopeDetailsOpen).toBeTrue();

      component.huList = Array.from({ length: 7 }, (_, i) => buildHuData({ id: `HU-${i + 1}` }));
      component.updateHuPagination();
      expect(component.huTotalPages).toBe(2);
      component.nextHuPage();
      expect(component.paginatedHuList.map((hu) => hu.id)).toEqual(['HU-6', 'HU-7']);
      component.nextHuPage();
      expect(component.huCurrentPage).toBe(2);
      component.previousHuPage();
      expect(component.huCurrentPage).toBe(1);

      component.huList = [];
      component.updateHuPagination();
      expect(component.huCurrentPage).toBe(1);
      expect(component.paginatedHuList).toEqual([]);
    });

    it('borra una HU: la quita de la vista, sincroniza la BD y refresca la cabecera', async () => {
      const huSync = TestBed.inject(HuSyncService);
      spyOn(huSync, 'invalidateHu');
      await component.ngOnInit();
      await openPlan();

      component.requestDeleteSelectedHU();
      expect(toast.warning).toHaveBeenCalledWith('Selecciona al menos una HU para borrar');

      await component.deleteHU(component.huList[0], new MouseEvent('click'));
      expect(component.isDeleteHuModalOpen).toBeTrue();
      expect(component.deleteHuModalMessage).toBe(
        '¿Deseas borrar la HU "HU-1: Pagar factura"?\n\nEsta acción eliminará también sus casos y pasos.',
      );

      await component.onConfirmDeleteHU();

      expect(component.isDeleteHuModalOpen).toBeFalse();
      expect(component.huList.map((hu) => hu.id)).toEqual(['HU-2']);
      expect(component.selectedTestPlan!.user_stories!.map((us) => us.id)).toEqual(['us-uuid-2']);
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
      component.onToggleSelectAllVisibleHus(true);

      component.requestDeleteSelectedHU();
      expect(component.deleteHuModalMessage).toContain('¿Deseas borrar 2 HUs seleccionadas?');
      await component.onConfirmDeleteHU();

      expect(component.huList.map((hu) => hu.id)).toEqual(['HU-1', 'HU-2']);
      expect(component.selectedHuIds).toEqual(['HU-1', 'HU-2']);
      expect(component.selectedTestPlan!.user_stories!.length).toBe(2);
      expect(toast.update).toHaveBeenCalledWith('toast-1', {
        type: 'error',
        message: 'No se pudieron borrar las HUs en base de datos',
        duration: 5000,
      });

      component.onCancelDeleteHU();
      expect(component.husToDelete).toEqual([]);
    });
  });

  describe('edición y guardado', () => {
    it('editar una sección guarda solo los metadatos tras 800 ms', fakeAsync(() => {
      component.selectTestPlan({ id: 'plan-1' });
      flushMicrotasks();

      component.handleSectionChange({ section: 'strategy', content: 'Nueva estrategia' });
      component.handleSectionChange({ section: 'limitations', content: 'Nuevas limitaciones' });
      expect(component.strategyContent).toBe('Nueva estrategia');
      tick(799);
      expect(ports.testPlans.update).not.toHaveBeenCalled();
      tick(1);
      flushMicrotasks();

      expect(ports.testPlans.update).toHaveBeenCalledOnceWith(
        'plan-1',
        jasmine.objectContaining({
          title: 'Plan de pagos',
          strategy: 'Nueva estrategia',
          limitations: 'Nuevas limitaciones',
        }),
        FAKE_USER_ID,
      );
      expect(ports.userStories.syncPlanUserStories).not.toHaveBeenCalled();
    }));

    it('al destruir el componente se cancelan los auto-guardados pendientes', fakeAsync(() => {
      component.selectTestPlan({ id: 'plan-1' });
      flushMicrotasks();

      component.handleSectionChange({ section: 'outOfScope', content: 'x' });
      component.handleRiskDataChange(component.riskStrategyData);
      component.ngOnDestroy();
      tick(1000);
      flushMicrotasks();

      expect(ports.testPlans.update).not.toHaveBeenCalled();
      expect(ports.testPlans.upsertRiskStrategy).not.toHaveBeenCalled();
    }));

    it('el cambio de riesgo se auto-guarda tras 800 ms con una copia de los datos', fakeAsync(() => {
      component.selectTestPlan({ id: 'plan-1' });
      flushMicrotasks();
      const risk = {
        probabilidadDe: 'Caída',
        puedeOcurrir: 'Red',
        loQuePodriaOcasionar: 'Pérdida',
        impacto: '5 - Crítico',
        probabilidad: '50% - Puede ocurrir',
        positiveScenarios: ['a', 'b'],
        alternateScenarios: ['c'],
      };

      component.handleRiskDataChange(risk);
      expect(component.riskStrategyData.positiveScenarios).not.toBe(risk.positiveScenarios);
      tick(800);
      flushMicrotasks();

      expect(ports.testPlans.upsertRiskStrategy).toHaveBeenCalledOnceWith('plan-1', risk);
    }));

    it('COMPORTAMIENTO ACTUAL: guardar sin cambios marcados hace el guardado completo de HUs, casos y pasos', async () => {
      await openPlan();

      await component.saveToDatabase();

      expect(toast.loading).toHaveBeenCalledWith('Guardando cambios en la base de datos...');
      expect(ports.testPlans.update).toHaveBeenCalledWith(
        'plan-1',
        jasmine.objectContaining({ title: 'Plan de pagos' }),
        FAKE_USER_ID,
      );
      const [planId, , stories] = ports.userStories.syncPlanUserStories.calls.mostRecent().args;
      expect(planId).toBe('plan-1');
      expect(stories.map((us) => [us.id, us.custom_id, us.position])).toEqual([
        ['us-uuid-1', 'HU-1', 0],
        ['us-uuid-2', 'HU-2', 1],
      ]);
      expect(stories[0].test_cases![0].test_case_steps!.map((s) => [s.step_number, s.action])).toEqual([
        [1, 'Ingresar al módulo de pagos'],
        [2, 'Confirmar pago'],
      ]);
      expect(ports.testPlans.upsertRiskStrategy).toHaveBeenCalledWith('plan-1', component.riskStrategyData);
      expect(toast.update).toHaveBeenCalledWith('toast-1', {
        type: 'success',
        message: '✅ "Plan de pagos" guardado exitosamente',
        duration: 4500,
      });
      expect(component.savingToDatabase).toBeFalse();
    });

    it('COMPORTAMIENTO ACTUAL: si falla la actualización de metadatos el guardado se informa como exitoso', async () => {
      await openPlan();
      ports.testPlans.update.and.rejectWith(new Error('permiso denegado'));
      component.handleSectionChange({ section: 'assumptions', content: 'Supuesto nuevo' });

      await component.saveToDatabase();

      // COMPORTAMIENTO ACTUAL: DatabaseService.updateTestPlan devuelve false y el componente lo ignora.
      expect(ports.testPlans.update).toHaveBeenCalledTimes(1);
      expect(ports.userStories.syncPlanUserStories).not.toHaveBeenCalled();
      expect(toast.update).toHaveBeenCalledWith('toast-1', {
        type: 'success',
        message: '✅ "Plan de pagos" guardado exitosamente',
        duration: 4500,
      });
    });

    it('avisa si el riesgo no se pudo persistir o si falla el guardado del plan', async () => {
      await component.saveToDatabase();
      expect(toast.warning).toHaveBeenCalledWith('No hay test plan seleccionado');

      await openPlan();
      ports.testPlans.upsertRiskStrategy.and.rejectWith(new Error('riesgo'));
      await component.saveToDatabase();
      expect(toast.update).toHaveBeenCalledWith('toast-1', {
        type: 'success',
        message: '✅ "Plan de pagos" guardado. Riesgos pendientes de persistir en BD',
        duration: 4500,
      });

      ports.userStories.syncPlanUserStories.and.rejectWith(new Error('sync'));
      await component.saveToDatabase();
      expect(toast.update).toHaveBeenCalledWith('toast-1', {
        type: 'error',
        message: 'Error al guardar en la base de datos. Verifica la consola para más detalles',
        duration: 5000,
      });
      expect(component.savingToDatabase).toBeFalse();
    });
  });

  describe('generación con IA', () => {
    it('genera el riesgo con IA, normaliza niveles y escenarios y lo guarda', async () => {
      await openPlan();
      ai.generateRiskStrategy.and.returnValue(
        of({
          probabilidadDe: ' Caída ',
          puedeOcurrir: 'Fallo de red',
          loQuePodriaOcasionar: 'Pagos duplicados',
          impactLevel: 4,
          probabilityLevel: '75',
          positiveScenarios: ['pago exitoso'],
          alternateScenarios: ['escenario inventado', 'otro'],
        }),
      );

      component.generateRiskStrategyWithAI();
      await fixture.whenStable();

      const args = ai.generateRiskStrategy.calls.mostRecent().args;
      expect(args[1]).toEqual(['HU-1 - Pago exitoso']);
      expect(args[2]).toBe(2);
      expect(args[3]).toEqual([]);
      expect(component.riskStrategyData).toEqual({
        probabilidadDe: 'Caída',
        puedeOcurrir: 'Fallo de red',
        loQuePodriaOcasionar: 'Pagos duplicados',
        impacto: '4 - Alto',
        probabilidad: '75% - Gran posibilidad de ocurrir',
        positiveScenarios: ['HU-1 - Pago exitoso', ''],
        alternateScenarios: ['escenario inventado'],
      });
      expect(component.loadingRiskAI).toBeFalse();
      expect(ports.testPlans.upsertRiskStrategy).toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith('Riesgo para estrategia de pruebas generado con IA');

      ai.generateRiskStrategy.and.returnValue(throwError(() => new Error('IA caída')));
      component.generateRiskStrategyWithAI();
      expect(ai.generateRiskStrategy.calls.mostRecent().args[3]).toEqual([
        'Evento: Caída | Causa: Fallo de red | Consecuencia: Pagos duplicados',
      ]);
      expect(component.errorRiskAI).toBe('IA caída');
      expect(toast.error).toHaveBeenCalledWith('No se pudo generar el riesgo: IA caída');

      component.huList = [];
      component.generateRiskStrategyWithAI();
      expect(ai.generateRiskStrategy).toHaveBeenCalledTimes(2);
      expect(component.riskStrategyData.probabilidadDe).toBe('');
    });

    it('mejora una sección estática con IA y compacta la respuesta', fakeAsync(() => {
      component.regenerateStaticSectionWithAI('strategy');
      expect(toast.warning).toHaveBeenCalledWith(
        'No hay un test plan seleccionado o no hay HUs para proporcionar contexto',
      );

      component.selectTestPlan({ id: 'plan-1' });
      flushMicrotasks();
      ai.generateEnhancedStaticSectionContent.and.returnValue(of('- Probar pagos.\n- Probar reversos.'));

      component.regenerateStaticSectionWithAI('strategy');

      expect(ai.generateEnhancedStaticSectionContent.calls.mostRecent().args[0]).toBe('Estrategia');
      expect(ai.generateEnhancedStaticSectionContent.calls.mostRecent().args[1]).toBe('Pruebas funcionales manuales');
      expect(component.strategyContent).toBe('Probar pagos.\nProbar reversos.');
      expect(component.loadingStrategyAI).toBeFalse();
      expect(toast.success).toHaveBeenCalledWith('Sección "Estrategia" mejorada con IA exitosamente');
      tick(800);
      flushMicrotasks();
      expect(ports.userStories.syncPlanUserStories).toHaveBeenCalled();

      ai.generateEnhancedStaticSectionContent.and.returnValue(of('  '));
      component.regenerateStaticSectionWithAI('limitations');
      expect(toast.info).toHaveBeenCalledWith(
        'La sección "Limitaciones" ya está completa. No se sugirieron mejoras adicionales',
      );
      expect(component.limitationsContent).toBe('Ambiente compartido');

      ai.generateEnhancedStaticSectionContent.and.returnValue(throwError(() => new Error('cuota')));
      component.regenerateStaticSectionWithAI('assumptions');
      expect(component.errorAssumptionsAI).toBe('cuota');
      expect(toast.error).toHaveBeenCalledWith('Error al mejorar "Supuestos": cuota');
      expect(component.loadingAssumptionsAI).toBeFalse();

      const callsBefore = ai.generateEnhancedStaticSectionContent.calls.count();
      // COMPORTAMIENTO ACTUAL: Equipo y Repositorio se ignoran en silencio (sin aviso al usuario).
      component.regenerateStaticSectionWithAI('team');
      component.regenerateStaticSectionWithAI('repositoryLink');
      expect(ai.generateEnhancedStaticSectionContent.calls.count()).toBe(callsBefore);
      expect(component.loadingTeamAI).toBeFalse();
    }));
  });

  describe('eliminar planes', () => {
    beforeEach(async () => {
      ports.testPlans.listHeaders.and.resolveTo(buildPlanHeaders(3));
      await component.ngOnInit();
    });

    it('pide confirmación, borra el plan y recarga la lista', async () => {
      const stop = new MouseEvent('click');
      spyOn(stop, 'stopPropagation');
      component.deleteSinglePlan(component.testPlans[1], stop);
      expect(stop.stopPropagation).toHaveBeenCalled();
      expect(component.isDeleteModalOpen).toBeTrue();
      expect(component.deleteModalMessage).toBe('¿Estás seguro de eliminar "Plan 2"?\n\nEsta acción no se puede deshacer.');

      component.onCancelDeleteTestPlan();
      expect(component.isDeleteModalOpen).toBeFalse();
      await component.onConfirmDelete();
      expect(ports.testPlans.delete).not.toHaveBeenCalled();

      const pointer = new PointerEvent('pointerdown');
      spyOn(pointer, 'preventDefault');
      component.onDeleteButtonPointerDown(pointer, component.testPlans[1]);
      expect(pointer.preventDefault).toHaveBeenCalled();
      ports.testPlans.listHeaders.and.resolveTo([buildPlanHeader({ id: 'plan-1' }), buildPlanHeader({ id: 'plan-3' })]);

      await component.onConfirmDelete();

      expect(ports.testPlans.delete).toHaveBeenCalledOnceWith('plan-2', FAKE_USER_ID);
      expect(toast.loading).toHaveBeenCalledWith('Eliminando test plan...');
      expect(toast.dismiss).toHaveBeenCalledWith('toast-1');
      expect(toast.success).toHaveBeenCalledWith('Test plan eliminado exitosamente');
      expect(ids(component.testPlans)).toEqual(['plan-1', 'plan-3']);
    });

    it('borrado múltiple con un fallo parcial recarga la lista y avisa', async () => {
      component.deleteSelectedPlans();
      expect(toast.warning).toHaveBeenCalledWith('Selecciona al menos un registro para eliminar');

      component.onPlanSelectionChange(component.testPlans[0], true);
      component.onPlanSelectionChange(component.testPlans[2], true);
      component.deleteSelectedPlans();
      expect(component.testPlanToDelete).toBeNull();
      expect(component.deleteModalMessage).toBe(
        '¿Estás seguro de eliminar 2 test plans?\n\nEsta acción no se puede deshacer.',
      );
      ports.testPlans.delete.and.callFake(async (id: string) => {
        if (id === 'plan-3') throw new Error('RLS');
      });
      ports.testPlans.listHeaders.and.resolveTo([buildPlanHeader({ id: 'plan-2' }), buildPlanHeader({ id: 'plan-3' })]);

      await component.onConfirmDelete();

      expect(ports.testPlans.delete.calls.allArgs()).toEqual([
        ['plan-1', FAKE_USER_ID],
        ['plan-3', FAKE_USER_ID],
      ]);
      expect(toast.loading).toHaveBeenCalledWith('Eliminando 2 test plans...');
      expect(toast.warning).toHaveBeenCalledWith(
        'Se eliminaron 1 de 2 test plans. Revisa permisos/políticas en BD.',
      );
      expect(ids(component.testPlans)).toEqual(['plan-2', 'plan-3']);
      expect(component.selectedPlanIds).toEqual(['plan-3']);
    });

    it('con un único seleccionado usa el borrado individual y valida que haya id', async () => {
      component.onPlanSelectionChange(component.testPlans[0], true);
      component.deleteSelectedPlans();
      expect(component.testPlanToDelete).toBe(component.testPlans[0]);

      component.deleteTestPlan({ title: 'Sin id' });
      await component.onConfirmDelete();
      expect(toast.error).toHaveBeenCalledWith('No se encontró un ID válido para eliminar');
      expect(ports.testPlans.delete).not.toHaveBeenCalled();
    });
  });

  describe('exportaciones', () => {
    it('exporta a DOCX y Excel o avisa cuando no se puede', async () => {
      await component.exportExecutionMatrixToDOCX(buildHuData({ detailedTestCases: [] }));
      expect(toast.warning).toHaveBeenCalledWith('No hay casos de prueba válidos para exportar');

      const hu = buildHuData();
      await component.exportExecutionMatrixToDOCX(hu);
      expect(exportService.exportToDOCX).toHaveBeenCalledWith(hu);
      expect(toast.success).toHaveBeenCalledWith('Matriz (.docx) exportada exitosamente');

      exportService.exportToDOCX.and.rejectWith(new Error('docx'));
      await component.exportExecutionMatrixToDOCX(hu);
      expect(toast.error).toHaveBeenCalledWith('Error al exportar la matriz (.docx)');

      component.matrixExporter = undefined as unknown as ExcelMatrixExporterComponent;
      component.exportExecutionMatrixToExcel(hu);
      expect(toast.error).toHaveBeenCalledWith('El componente para exportar no se ha cargado correctamente');

      const exporter = jasmine.createSpyObj<ExcelMatrixExporterComponent>('Exporter', ['generateMatrixExcel']);
      component.matrixExporter = exporter;
      component.exportExecutionMatrixToExcel(hu);
      expect(exporter.generateMatrixExcel).toHaveBeenCalledWith(hu);
    });

    it('COMPORTAMIENTO ACTUAL: la exportación HTML inserta los textos sin escapar', () => {
      component.exportExecutionMatrixToHtml(buildHuData({ detailedTestCases: [] }));
      expect(toast.warning).toHaveBeenCalledWith('No hay casos de prueba para exportar');

      const hu = buildHuData({
        id: 'HU-1',
        detailedTestCases: [
          {
            title: '<b>Pago</b>',
            preconditions: 'Saldo',
            expectedResults: 'OK',
            steps: [
              { numero_paso: 1, accion: 'Abrir' },
              { numero_paso: 2, accion: 'Pagar' },
            ],
          },
        ],
      });
      component.exportExecutionMatrixToHtml(hu);

      const [html, fileName] = exportService.exportToHTML.calls.mostRecent().args;
      expect(fileName).toBe('Matriz_HU-1');
      expect(html).toContain('<h1>Matriz de Ejecución - HU-1</h1>');
      expect(html).toContain('<td>HU-1_CP1</td>');
      // COMPORTAMIENTO ACTUAL: el HTML del título se inserta tal cual (no se escapa).
      expect(html).toContain('<td><b>Pago</b></td>');
      expect(html).toContain('<td>1. Abrir<br>2. Pagar</td>');
      expect(toast.success).toHaveBeenCalledWith('Matriz exportada a HTML exitosamente');

      exportService.exportToHTML.and.throwError('disco lleno');
      component.exportExecutionMatrixToHtml(hu);
      expect(toast.error).toHaveBeenCalledWith('Error al exportar la matriz a HTML');
    });
  });
});
