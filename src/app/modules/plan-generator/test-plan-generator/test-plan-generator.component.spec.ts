import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { PLAN_SECTION_DEFAULTS, TestPlanCreationService } from '@domain/usecases/plan/test-plan-creation.service';
import {
  GeneralSectionsConfig,
  GeneralSectionsConfigService,
} from '@domain/usecases/settings-sync/general-sections-config.service';
import { LocalStorageService } from '@core/services/local-storage.service';
import { ToastService } from '@core/services/toast.service';
import type { HUData } from '@domain/models/hu-data.model';
import { TestCaseGeneratorComponent } from '../test-case-generator/test-case-generator.component';
import { TestPlanGeneratorComponent } from './test-plan-generator.component';
import { PlanDraftStore } from './state/plan-draft.store';
import { buildHuData } from '../../../../testing/fixtures/hu.fixture';

@Component({
  selector: 'app-test-case-generator',
  template: 'generador de casos',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class GeneratorStubComponent {
  initialSprint = input<string>();
  initialCellName = input<string>();
  accumulatedHUsCount = input<number>();
  huSaved = output<HUData>();
  huGenerated = output<HUData | null>();
  generationCancelled = output<{ huSaved: boolean }>();
  cellNameChanged = output<string>();
}

const CONFIG: GeneralSectionsConfig = {
  repositoryLink: 'https://repo.local/pruebas - Repos',
  teamContent: 'Analista – TCS: Ana',
  planTitleTemplate: 'Plan {HU}',
};

describe('TestPlanGeneratorComponent', () => {
  let fixture: ComponentFixture<TestPlanGeneratorComponent>;
  let creation: jasmine.SpyObj<TestPlanCreationService>;
  let local: jasmine.SpyObj<LocalStorageService>;
  let toast: jasmine.SpyObj<ToastService>;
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
    fixture.detectChanges();
  }

  const plan = (): PlanDraftStore => fixture.debugElement.injector.get(PlanDraftStore);
  /** El generador que ve el usuario (`null` si ya se ocultó). */
  const generator = (): GeneratorStubComponent | undefined => {
    fixture.detectChanges();
    return fixture.debugElement.query(By.directive(GeneratorStubComponent))?.componentInstance;
  };

  /** Emite la HU y espera a que el plan se guarde. */
  async function generate(hu: HUData | null): Promise<void> {
    generator()!.huGenerated.emit(hu);
    await fixture.whenStable();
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
    db = jasmine.createSpyObj<DatabaseService>('DatabaseService', ['isReady']);
    db.isReady.and.returnValue(true);
    config = jasmine.createSpyObj<GeneralSectionsConfigService>('GeneralSectionsConfigService', ['getConfig', 'ready']);
    config.getConfig.and.returnValue(CONFIG);
    config.ready.and.resolveTo(CONFIG);

    await TestBed.configureTestingModule({
      imports: [TestPlanGeneratorComponent],
      providers: [
        provideRouter([]),
        { provide: TestPlanCreationService, useValue: creation },
        { provide: LocalStorageService, useValue: local },
        { provide: ToastService, useValue: toast },
        { provide: DatabaseService, useValue: db },
        { provide: GeneralSectionsConfigService, useValue: config },
      ],
    })
      .overrideComponent(TestPlanGeneratorComponent, {
        remove: { imports: [TestCaseGeneratorComponent] },
        add: { imports: [GeneratorStubComponent] },
      })
      .compileComponents();
    router = TestBed.inject(Router);
    navigate = spyOn(router, 'navigate').and.resolveTo(true);
  });

  it('plan nuevo: abre el generador con los parámetros globales y sin migas', () => {
    open();
    expect(text()).toContain('generador de casos');
    expect(text()).not.toContain('Añadir nueva HU');
    expect(plan().draft()).toEqual({
      ...PLAN_SECTION_DEFAULTS,
      title: '',
      cellName: '',
      repositoryLink: CONFIG.repositoryLink,
      team: CONFIG.teamContent,
      userStories: [],
    });
  });

  it('actualiza los parámetros al cargar la base de datos solo si el plan no trae los suyos', async () => {
    config.ready.and.resolveTo({ ...CONFIG, repositoryLink: 'repo-bd', teamContent: 'equipo-bd' });
    append({ teamContent: 'equipo del plan' });
    await fixture.whenStable();
    expect([plan().draft().repositoryLink, plan().draft().team]).toEqual(['repo-bd', 'equipo del plan']);
    // El plan que ya existe conserva su nombre aunque la plantilla sea otra.
    expect(plan().draft().title).toBe('Plan de pagos');
  });

  it('agregar HU a un plan existente: toma su contenido, muestra migas y vuelve al plan', () => {
    append({ initialSprint: 'Sprint 3' });
    expect(text()).toContain('Añadir nueva HU');
    expect([generator()!.initialSprint(), generator()!.initialCellName()]).toEqual(['Sprint 3', 'FURY']);
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLElement>('[data-testid="generator-btn-plan-detail"]')!
      .click();
    expect(navigate).toHaveBeenCalledOnceWith(['/viewer'], { queryParams: { id: 'plan-1' } });
    generator()!.generationCancelled.emit({ huSaved: false });
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it('la HU generada crea el plan, avisa y va a la lista a los 2 segundos', fakeAsync(() => {
    open();
    generator()!.cellNameChanged.emit('WAYRA');
    generator()!.huGenerated.emit(buildHuData());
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
    expect(generator()).toBeUndefined();
    expect(navigate).not.toHaveBeenCalled();
    tick(2000);
    expect(navigate).toHaveBeenCalledOnceWith(['/viewer']);
  }));

  it('en un plan existente, "Guardar HU" al salir la guarda en el plan y conserva el título', fakeAsync(() => {
    append();
    flushMicrotasks();
    generator()!.huSaved.emit(buildHuData({ id: '2' }));
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringContaining('(1 HU sin añadir al plan)'), 4000);
    generator()!.generationCancelled.emit({ huSaved: true });
    flushMicrotasks();
    expect(creation.create).not.toHaveBeenCalled();
    expect(creation.update).toHaveBeenCalledOnceWith(
      'plan-1',
      jasmine.objectContaining({
        title: 'Plan de pagos',
        userStories: [jasmine.objectContaining({ id: '7632264' }), jasmine.objectContaining({ id: '2' })],
      }),
    );
    expect(navigate).not.toHaveBeenCalled();
    tick(2000);
    expect(navigate).toHaveBeenCalledOnceWith(['/viewer']);
  }));

  it('descartar no saca de la pantalla si quedan HUs guardadas sin añadir al plan', () => {
    append();
    generator()!.huSaved.emit(buildHuData({ id: '2' }));
    generator()!.generationCancelled.emit({ huSaved: false });
    expect(navigate).not.toHaveBeenCalled();
    expect(creation.update).not.toHaveBeenCalled();
    expect(generator()?.accumulatedHUsCount()).toBe(1);
  });

  it('si falla el guardado, el formulario sigue y se puede confirmar sin repetir la HU', async () => {
    append();
    creation.update.and.rejectWith(new Error('sin red'));
    await generate(buildHuData({ id: '2' }));
    expect(generator()?.accumulatedHUsCount()).toBe(1);
    creation.update.and.resolveTo('plan-1');
    await generate(null);
    expect(creation.update.calls.mostRecent().args[1].userStories.map((hu) => hu.id)).toEqual(['7632264', '2']);
    expect(plan().pendingHus()).toBe(0);
  });

  it('muestra el motivo si no se puede guardar', async () => {
    open();
    for (const [error, message] of [
      [new Error('rls'), 'rls'],
      ['texto', 'texto'],
      [null, 'Error desconocido'],
    ] as const) {
      creation.create.and.rejectWith(error);
      await generate(buildHuData());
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
    await generate(buildHuData());
    expect(creation.create).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Plan de pruebas creado localmente con 1 Historia de Usuario');
  });

  it('una HU guardada se acumula sin crear el plan', () => {
    open();
    generator()!.huSaved.emit(buildHuData());
    generator()!.huSaved.emit(buildHuData({ id: '2' }));
    expect(generator()?.accumulatedHUsCount()).toBe(2);
    expect(creation.create).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringContaining('(2 HUs sin añadir al plan)'), 4000);
  });
});
