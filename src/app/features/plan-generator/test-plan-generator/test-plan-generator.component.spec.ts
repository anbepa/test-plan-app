import { Component, input, output } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { DatabaseService } from '@core/database/database.service';
import { ExportService } from '@core/export/export.service';
import { PLAN_SECTION_DEFAULTS, TestPlanCreationService } from '@core/plan/test-plan-creation.service';
import { GeneralSectionsConfig, GeneralSectionsConfigService } from '@core/services/general-sections-config.service';
import { LocalStorageService, TestPlanState } from '@core/services/local-storage.service';
import { ToastService } from '@core/services/toast.service';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import { TestCaseGeneratorComponent } from '../test-case-generator/test-case-generator.component';
import { TestPlanGeneratorComponent } from './test-plan-generator.component';
import { provideFakePorts } from '../../../../testing/fake-ports';
import { buildHuData } from '../../../../testing/fixtures/hu.fixture';

@Component({ selector: 'app-test-case-generator', template: 'generador de casos' })
class GeneratorStubComponent {
  initialGenerationMode = input<unknown>();
  initialSprint = input<unknown>();
  initialCellName = input<unknown>();
  accumulatedHUsCount = input<unknown>();
  huSaved = output<unknown>();
  huGenerated = output<unknown>();
  generationCancelled = output<void>();
  cellNameChanged = output<string>();
}

@Component({ selector: 'app-excel-matrix-exporter', template: '' })
class ExcelStubComponent {
  generateMatrixExcel = jasmine.createSpy('generateMatrixExcel');
}

const CONFIG: GeneralSectionsConfig = {
  repositoryLink: 'https://repo.local/pruebas - Repos',
  teamContent: 'Analista – TCS: Ana',
  planTitleTemplate: 'Plan {HU}',
};

describe('TestPlanGeneratorComponent (caracterización)', () => {
  let fixture: ComponentFixture<TestPlanGeneratorComponent>;
  let component: TestPlanGeneratorComponent;
  let creation: jasmine.SpyObj<TestPlanCreationService>;
  let local: jasmine.SpyObj<LocalStorageService>;
  let toast: jasmine.SpyObj<ToastService>;
  let exporter: jasmine.SpyObj<ExportService>;
  let ai: jasmine.SpyObj<AiUnifiedService>;
  let db: jasmine.SpyObj<DatabaseService>;
  let config: jasmine.SpyObj<GeneralSectionsConfigService>;
  let router: Router;
  let navigate: jasmine.Spy;

  const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

  function open(state?: Record<string, unknown>): void {
    spyOn(router, 'getCurrentNavigation').and.returnValue({
      extras: { state: state ?? {} },
    } as unknown as ReturnType<Router['getCurrentNavigation']>);
    fixture = TestBed.createComponent(TestPlanGeneratorComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  const append = (extra: Record<string, unknown> = {}) =>
    open({
      appendToTestPlanId: 'plan-1',
      testPlanTitle: 'Plan de pagos',
      cellName: 'FURY',
      huList: [buildHuData()],
      ...extra,
    });

  beforeEach(async () => {
    spyOn(console, 'error');
    spyOn(console, 'warn');
    creation = jasmine.createSpyObj<TestPlanCreationService>('TestPlanCreationService', [
      'create',
      'update',
      'planTitle',
    ]);
    creation.create.and.resolveTo('plan-nuevo');
    creation.update.and.resolveTo('plan-1');
    creation.planTitle.and.callFake((hus) => (hus.length ? `Plan ${hus[hus.length - 1].id}` : ''));
    local = jasmine.createSpyObj<LocalStorageService>('LocalStorageService', [
      'hasStoredState',
      'getStoredStateInfo',
      'loadTestPlanState',
      'autoSaveTestPlanState',
      'clearTestPlanState',
      'exportStateAsFile',
      'importStateFromFile',
      'getStorageSizeFormatted',
    ]);
    local.hasStoredState.and.returnValue(false);
    toast = jasmine.createSpyObj<ToastService>('ToastService', [
      'success',
      'error',
      'warning',
      'info',
      'loading',
      'update',
    ]);
    toast.loading.and.returnValue('toast-1');
    exporter = jasmine.createSpyObj<ExportService>('ExportService', [
      'escapeHtml',
      'exportToCSV',
      'exportToHTML',
      'formatSimpleScenarioTitles',
    ]);
    exporter.escapeHtml.and.callFake((v) => String(v ?? '').replace(/</g, '&lt;'));
    ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', [
      'generateTestPlanSections',
      'refineTestCasesDirect',
      'generateEnhancedStaticSectionContent',
    ]);
    db = jasmine.createSpyObj<DatabaseService>('DatabaseService', ['isReady']);
    db.isReady.and.returnValue(true);
    config = jasmine.createSpyObj<GeneralSectionsConfigService>('GeneralSectionsConfigService', ['getConfig', 'ready']);
    config.getConfig.and.returnValue(CONFIG);
    config.ready.and.resolveTo(CONFIG);

    await TestBed.configureTestingModule({
      imports: [TestPlanGeneratorComponent],
      providers: [
        provideRouter([]),
        ...provideFakePorts(),
        { provide: TestPlanCreationService, useValue: creation },
        { provide: LocalStorageService, useValue: local },
        { provide: ToastService, useValue: toast },
        { provide: ExportService, useValue: exporter },
        { provide: AiUnifiedService, useValue: ai },
        { provide: DatabaseService, useValue: db },
        { provide: GeneralSectionsConfigService, useValue: config },
      ],
    })
      .overrideComponent(TestPlanGeneratorComponent, {
        remove: { imports: [TestCaseGeneratorComponent, ExcelMatrixExporterComponent] },
        add: { imports: [GeneratorStubComponent, ExcelStubComponent] },
      })
      .compileComponents();
    router = TestBed.inject(Router);
    navigate = spyOn(router, 'navigate').and.resolveTo(true);
  });

  it('plan nuevo: abre el generador con los parámetros globales y sin migas', () => {
    open();
    expect(text()).toContain('generador de casos');
    expect(text()).not.toContain('Añadir nueva HU');
    expect(component.repositoryLink).toBe(CONFIG.repositoryLink);
    expect(component.teamContent).toBe(CONFIG.teamContent);
    expect(component.strategyContent).toBe(PLAN_SECTION_DEFAULTS.strategy);
  });

  it('actualiza los parámetros al cargar la base de datos solo si no se editaron', async () => {
    config.ready.and.resolveTo({ ...CONFIG, repositoryLink: 'repo-bd', teamContent: 'equipo-bd' });
    open();
    component.teamContent = 'editado';
    await fixture.whenStable();
    expect(component.repositoryLink).toBe('repo-bd');
    expect(component.teamContent).toBe('editado');
  });

  it('agregar HU a un plan existente: toma su contenido, muestra migas y navega', () => {
    append({ initialSprint: 'Sprint 3' });
    expect(text()).toContain('Añadir nueva HU');
    expect(component.generatorInitialSprint).toBe('Sprint 3');
    expect(component.generatorInitialCellName).toBe('FURY');
    component.goToPlanDetail();
    expect(navigate).toHaveBeenCalledWith(['/viewer'], { queryParams: { id: 'plan-1' } });
    component.goToCurrentPage();
    expect(navigate).toHaveBeenCalledWith(['/generator'], {
      state: jasmine.objectContaining({ appendToTestPlanId: 'plan-1', cellName: 'FURY' }),
    });
    component.onGenerationCancelledFromChild();
    expect(navigate.calls.mostRecent().args).toEqual([['/viewer'], { queryParams: { id: 'plan-1' } }]);
    expect(local.hasStoredState).not.toHaveBeenCalled();
  });

  it('la HU generada crea el plan, avisa y va a la lista a los 2 segundos', fakeAsync(() => {
    open();
    component.onCellNameChanged('WAYRA');
    void component.onHuGeneratedFromChild(buildHuData());
    flushMicrotasks();
    expect(creation.create).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        title: 'Plan 7632264',
        cellName: 'WAYRA',
        repositoryLink: CONFIG.repositoryLink,
        outOfScope: PLAN_SECTION_DEFAULTS.outOfScope,
        team: CONFIG.teamContent,
        userStories: [jasmine.objectContaining({ id: '7632264' })],
      }),
    );
    expect(toast.update).toHaveBeenCalledWith(
      'toast-1',
      jasmine.objectContaining({ type: 'success', message: '✅ "Plan 7632264" guardado con 1 HU(s)' }),
    );
    expect(local.autoSaveTestPlanState).toHaveBeenCalled();
    expect(component.activeTab).toBe('scenarios');
    expect(component.showTestCaseGenerator).toBeFalse();
    expect(navigate).not.toHaveBeenCalled();
    tick(2000);
    expect(navigate).toHaveBeenCalledOnceWith(['/viewer']);
  }));

  it('en un plan existente actualiza y conserva el título', fakeAsync(() => {
    append();
    void component.onHuGeneratedFromChild(buildHuData({ id: '2' }));
    flushMicrotasks();
    expect(creation.create).not.toHaveBeenCalled();
    expect(creation.update).toHaveBeenCalledOnceWith('plan-1', jasmine.objectContaining({ title: 'Plan de pagos' }));
    expect(component.huList.length).toBe(2);
    tick(2000);
  }));

  it('muestra el motivo si no se puede guardar', async () => {
    open();
    for (const [error, message] of [
      [new Error('rls'), 'rls'],
      [{ hint: 'revisa permisos' }, 'revisa permisos'],
      ['texto', 'texto'],
    ] as const) {
      creation.create.and.rejectWith(error);
      await component.onHuGeneratedFromChild(buildHuData());
      expect(toast.update).toHaveBeenCalledWith(
        'toast-1',
        jasmine.objectContaining({ type: 'error', message: `No se pudo guardar en BD: ${message}` }),
      );
    }
    expect(navigate).not.toHaveBeenCalled();
  });

  it('sin base de datos crea el plan solo en el navegador', async () => {
    db.isReady.and.returnValue(false);
    open();
    await component.onHuGeneratedFromChild(buildHuData());
    expect(creation.create).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Plan de pruebas creado localmente con 1 Historia de Usuario');
  });

  it('una HU guardada se acumula sin crear el plan', () => {
    open();
    component.onHuSavedFromChild(buildHuData());
    component.onHuSavedFromChild(buildHuData({ id: '2' }));
    expect(component.savedUserStoryIds).toEqual(['7632264', '2']);
    expect(creation.create).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringContaining('(2 HUs sin añadir al plan)'), 4000);
  });

  it('ofrece y recupera el borrador del navegador', () => {
    local.hasStoredState.and.returnValue(true);
    local.getStoredStateInfo.and.returnValue({ huCount: 1, lastUpdated: 'hoy' });
    local.loadTestPlanState.and.returnValue({ testPlanTitle: 'Borrador', huList: [buildHuData()] } as TestPlanState);
    open();
    expect(component.showLoadDataPrompt).toBeTrue();
    component.loadStoredData();
    expect(component.testPlanTitle).toBe('Borrador');
    expect(component.huList.length).toBe(1);
    expect(component.showLoadDataPrompt).toBeFalse();
    local.loadTestPlanState.and.returnValue(null);
    component.loadStoredData();
    expect(toast.error).toHaveBeenCalledWith('No se pudieron cargar los datos guardados');
  });

  it('borrar todo exige confirmar', () => {
    append();
    component.clearAllData();
    fixture.detectChanges();
    expect(text()).toContain('Confirmar eliminación');
    component.closeConfirmModal();
    component.confirmAction();
    expect(component.huList.length).toBe(1);
    component.clearAllData();
    component.confirmAction();
    expect(component.huList).toEqual([]);
    expect(local.clearTestPlanState).toHaveBeenCalledTimes(1);
  });

  it('regenera el alcance y muestra el error de la IA', () => {
    append();
    const hu = component.huList[0];
    ai.generateTestPlanSections.and.returnValue(of('Alcance nuevo'));
    component.regenerateScope(hu);
    expect(hu.generatedScope).toBe('Alcance nuevo');
    expect(component.downloadPreviewHtmlContent).toContain('Alcance nuevo');
    ai.generateTestPlanSections.and.returnValue(throwError(() => new Error('sin cupo')));
    component.regenerateScope(hu);
    expect(hu.errorScope).toBe('sin cupo');
    expect(hu.loadingScope).toBeFalse();
    hu.originalInput.description = '';
    component.regenerateScope(hu);
    expect(toast.warning).toHaveBeenCalledWith('Alcance solo se regenera para HUs con descripción/criterios');
  });

  it('refina los casos con la técnica y el contexto indicados', () => {
    append();
    const hu = component.huList[0];
    ai.refineTestCasesDirect.and.returnValue(
      of({ testCases: [] }) as ReturnType<AiUnifiedService['refineTestCasesDirect']>,
    );
    component.handleConfigRefineWithAI(hu, { technique: 'Límites', context: 'más negativos' });
    expect(ai.refineTestCasesDirect).toHaveBeenCalledOnceWith(
      hu.originalInput,
      jasmine.any(Array),
      'Límites',
      'más negativos',
    );
    expect(toast.success).toHaveBeenCalledWith('Casos de prueba refinados exitosamente');
    component.refineDetailedTestCases(hu);
    expect(toast.warning).toHaveBeenCalledWith('No hay casos de prueba para refinar');
  });

  it('mejora con IA las secciones, pero nunca el repositorio ni el equipo', () => {
    append();
    ai.generateEnhancedStaticSectionContent.and.returnValue(of('Texto mejorado'));
    component.regenerateStaticSectionWithAI('repositoryLink');
    component.regenerateStaticSectionWithAI('team');
    expect(ai.generateEnhancedStaticSectionContent).not.toHaveBeenCalled();
    component.regenerateStaticSectionWithAI('strategy');
    expect(component.strategyContent).toContain('Texto mejorado');
    expect(component.loadingStrategyAI).toBeFalse();
    ai.generateEnhancedStaticSectionContent.and.returnValue(of(' '));
    component.regenerateStaticSectionWithAI('assumptions');
    expect(component.errorAssumptionsAI).toContain('no generó contenido');
    ai.generateEnhancedStaticSectionContent.and.returnValue(throwError(() => new Error('x')));
    component.regenerateStaticSectionWithAI('limitations');
    expect(component.errorLimitationsAI).toBe('x');
  });

  it('la vista previa escapa el contenido y arma la tabla del equipo', () => {
    append({ teamContent: 'Analista: TCS: Ana\nSin nombre', huList: [buildHuData({ title: '<b>x' })] });
    const html = component.generatePlanContentHtmlString();
    expect(html).toContain('&lt;b>x');
    expect(html).toContain('Analista: TCS</td>');
    expect(html).toContain('>Ana</td>');
    const plain = component.generatePlanContentString();
    expect(plain).toContain('Título del Plan de Pruebas: Plan de pagos');
    expect(plain).toContain('ID 7632264: <b>x (Técnica: Automática)');
    component.huList = [];
    component.testPlanTitle = '';
    expect(component.generatePlanContentString()).toBe('Plan de pruebas aún no generado. Añade entradas.');
  });

  it('exporta CSV y HTML, y avisa si no hay contenido', () => {
    append();
    component.exportExecutionMatrix(component.huList[0]);
    expect(exporter.exportToCSV).toHaveBeenCalledOnceWith(component.huList[0]);
    component.exportExecutionMatrixToHtml(component.huList[0]);
    expect(component.matrixExporter.generateMatrixExcel).toHaveBeenCalledOnceWith(component.huList[0]);
    component.downloadWord();
    expect(exporter.exportToHTML).toHaveBeenCalledOnceWith(jasmine.any(String), 'Plan de pagos');
    component.exportExecutionMatrix(buildHuData({ detailedTestCases: [] }));
    expect(toast.warning).toHaveBeenCalledWith('No hay casos de prueba válidos para exportar');
    component.huList = [];
    component.testPlanTitle = '';
    component.downloadWord();
    expect(toast.warning).toHaveBeenCalledWith('No hay contenido del plan para descargar');
  });

  it('la edición de secciones y de la HU abre el detalle y guarda el borrador al cerrar', () => {
    append();
    component.toggleStaticEdit('strategy');
    expect([component.editingStrategy, component.isStrategyDetailsOpen]).toEqual([true, true]);
    expect(local.autoSaveTestPlanState).not.toHaveBeenCalled();
    component.toggleStaticEdit('strategy');
    expect(local.autoSaveTestPlanState).toHaveBeenCalledTimes(1);
    const hu = component.huList[0];
    component.toggleEdit(hu, 'scope');
    expect([hu.editingScope, hu.isScopeDetailsOpen]).toEqual([true, true]);
    component.handleScenariosTestCasesChanged(hu, []);
    expect(hu.detailedTestCases).toEqual([]);
  });
});
