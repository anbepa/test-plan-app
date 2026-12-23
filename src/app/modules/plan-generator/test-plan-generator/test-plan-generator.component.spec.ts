import { Component, input, output } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { PLAN_SECTION_DEFAULTS, TestPlanCreationService } from '@domain/usecases/plan/test-plan-creation.service';
import { GeneralSectionsConfig, GeneralSectionsConfigService } from '@domain/usecases/settings-sync/general-sections-config.service';
import { LocalStorageService } from '@core/services/local-storage.service';
import { ToastService } from '@core/services/toast.service';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import type { HUData } from '@domain/models/hu-data.model';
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
  generationCancelled = output<{ huSaved: boolean }>();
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
    local = jasmine.createSpyObj<LocalStorageService>('LocalStorageService', ['autoSaveTestPlanState']);
    toast = jasmine.createSpyObj<ToastService>('ToastService', [
      'success',
      'error',
      'warning',
      'info',
      'loading',
      'update',
    ]);
    toast.loading.and.returnValue('toast-1');
    exporter = jasmine.createSpyObj<ExportService>('ExportService', ['exportToCSV']);
    ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', ['generateEnhancedStaticSectionContent']);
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
    void component.onGenerationCancelledFromChild({ huSaved: false });
    expect(navigate.calls.mostRecent().args).toEqual([['/viewer'], { queryParams: { id: 'plan-1' } }]);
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

  it('en un plan existente, "Guardar HU" al salir la guarda en el plan', fakeAsync(() => {
    append();
    component.onHuSavedFromChild(buildHuData({ id: '2' }));
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringContaining('(1 HU sin añadir al plan)'), 4000);
    void component.onGenerationCancelledFromChild({ huSaved: true });
    flushMicrotasks();
    expect(creation.update).toHaveBeenCalledOnceWith(
      'plan-1',
      jasmine.objectContaining({
        userStories: [jasmine.objectContaining({ id: '7632264' }), jasmine.objectContaining({ id: '2' })],
      }),
    );
    expect(navigate).not.toHaveBeenCalled();
    tick(2000);
    expect(navigate).toHaveBeenCalledOnceWith(['/viewer']);
  }));

  it('descartar no saca de la pantalla si quedan HUs guardadas sin añadir al plan', async () => {
    append();
    component.onHuSavedFromChild(buildHuData({ id: '2' }));
    await component.onGenerationCancelledFromChild({ huSaved: false });
    expect(navigate).not.toHaveBeenCalled();
    expect(creation.update).not.toHaveBeenCalled();
    expect(component.showTestCaseGenerator).toBeTrue();
  });

  it('si falla el guardado, vuelve al formulario y se puede confirmar sin repetir la HU', async () => {
    append();
    creation.update.and.rejectWith(new Error('sin red'));
    await component.onHuGeneratedFromChild(buildHuData({ id: '2' }));
    expect(component.showTestCaseGenerator).toBeTrue();
    expect(component.savedUserStoryIds).toEqual(['2']);
    creation.update.and.resolveTo('plan-1');
    await component.onHuGeneratedFromChild({} as HUData);
    expect(component.huList.map((hu) => hu.id)).toEqual(['7632264', '2']);
    expect(component.savedUserStoryIds).toEqual([]);
  });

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
});
