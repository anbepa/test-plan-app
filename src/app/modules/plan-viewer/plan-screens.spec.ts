import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { GeneralSectionsConfigService } from '@domain/usecases/settings-sync/general-sections-config.service';
import { ToastService } from '@core/services/toast.service';
import { provideFakePorts } from '../../../testing/fake-ports';
import { GeneralSectionsViewComponent } from './general-sections-view/general-sections-view.component';
import { RiskStrategyViewComponent } from './risk-strategy-view/risk-strategy-view.component';
import { TestPlanPreviewComponent } from './test-plan-preview/test-plan-preview.component';

/** Estas pantallas solo se redibujan cuando avisan un cambio: se comprueba que cada respuesta tardía se vea. */
describe('Pantallas del plan: se actualizan al llegar los datos', () => {
  let db: jasmine.SpyObj<DatabaseService>;
  let ai: jasmine.SpyObj<AiUnifiedService>;
  let azure: jasmine.SpyObj<AzureDevOpsEvidenceService>;
  let resolvePlan: (plan: unknown) => void;
  let rejectPlan: (error: Error) => void;

  const PLAN = { id: 'p1', title: 'Plan 1', strategy: 'Estrategia guardada', out_of_scope: 'Nada', user_stories: [] };

  /** Deja pasar un turno real del navegador, como cuando responde la base de datos. */
  const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

  function open<T>(type: Type<T>): { el: HTMLElement } {
    const fixture = TestBed.createComponent(type);
    fixture.autoDetectChanges();
    return { el: fixture.nativeElement as HTMLElement };
  }

  const button = (el: HTMLElement, label: string): HTMLButtonElement =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes(label)) as HTMLButtonElement;

  beforeEach(() => {
    spyOn(console, 'error');
    db = jasmine.createSpyObj<DatabaseService>('DatabaseService', [
      'getCachedTestPlan',
      'getTestPlanById',
      'getRiskStrategyByTestPlanId',
      'upsertRiskStrategy',
      'updateTestPlan',
    ]);
    db.getCachedTestPlan.and.returnValue(null);
    db.getTestPlanById.and.returnValue(
      new Promise((resolve, reject) => {
        resolvePlan = resolve as (plan: unknown) => void;
        rejectPlan = reject;
      }),
    );
    db.getRiskStrategyByTestPlanId.and.resolveTo(null);
    ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', ['generateRiskStrategy']);
    azure = jasmine.createSpyObj<AzureDevOpsEvidenceService>('AzureDevOpsEvidenceService', ['validateTestPlan']);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        ...provideFakePorts(),
        { provide: DatabaseService, useValue: db },
        { provide: AiUnifiedService, useValue: ai },
        { provide: AzureDevOpsEvidenceService, useValue: azure },
        { provide: TestPlanMapperService, useValue: { mapDbTestPlanToHUList: () => [], getHuSummaryForAI: () => '' } },
        {
          provide: GeneralSectionsConfigService,
          useValue: { ready: async () => ({ repositoryLink: 'https://repo', teamContent: 'QA: Ana' }) },
        },
        {
          provide: ToastService,
          useValue: jasmine.createSpyObj('ToastService', ['success', 'error', 'warning', 'info', 'loading', 'dismiss']),
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: convertToParamMap({ id: 'p1' }) },
            paramMap: of(convertToParamMap({ id: 'p1' })),
          },
        },
      ],
    });
    spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
  });

  it('vista previa: cambia la carga por el plan', async () => {
    const { el } = open(TestPlanPreviewComponent);
    expect(el.querySelector('.loading-state')).not.toBeNull();
    resolvePlan(PLAN);
    await tick();
    expect(el.querySelector('.loading-state')).toBeNull();
    expect(el.textContent).toContain('Estrategia guardada');
  });

  it('vista previa: muestra el error si la base de datos falla', async () => {
    const { el } = open(TestPlanPreviewComponent);
    rejectPlan(new Error('sin red'));
    await tick();
    expect(el.querySelector('.error-state')?.textContent).toContain('Error al cargar el plan');
  });

  it('secciones generales: muestra el texto guardado al terminar la carga', async () => {
    const { el } = open(GeneralSectionsViewComponent);
    expect(el.querySelector('.loading-state')).not.toBeNull();
    resolvePlan(PLAN);
    await tick();
    expect(el.querySelector('.loading-state')).toBeNull();
    expect(el.textContent).toContain('Estrategia guardada');
  });

  it('riesgos: carga, genera con IA y muestra el error de la IA', async () => {
    const { el } = open(RiskStrategyViewComponent);
    resolvePlan(PLAN);
    await tick();
    expect(el.querySelector('.loading-state')).toBeNull();

    const answer = new Subject<unknown>();
    ai.generateRiskStrategy.and.returnValue(answer as never);
    button(el, 'Generar con IA').click();
    await tick();
    expect(el.textContent).toContain('Generando...');
    answer.next({ evento: 'Pagos duplicados', causa: 'Doble clic', consecuencia: 'Reclamos' });
    answer.complete();
    await tick();
    expect(el.textContent).toContain('Generar con IA');
    expect(Array.from(el.querySelectorAll('textarea')).map((t) => t.value)).toContain('Pagos duplicados');

    const failed = new Subject<unknown>();
    ai.generateRiskStrategy.and.returnValue(failed as never);
    button(el, 'Generar con IA').click();
    failed.error(new Error('Se agotó el cupo'));
    await tick();
    expect(el.querySelector('.error-inline')?.textContent).toContain('Se agotó el cupo');
  });

  it('riesgos: guardar vuelve a habilitar los botones y Azure muestra el plan validado', async () => {
    const { el } = open(RiskStrategyViewComponent);
    resolvePlan(PLAN);
    await tick();
    let saved!: (ok: boolean) => void;
    db.upsertRiskStrategy.and.returnValue(new Promise((resolve) => (saved = resolve)));
    button(el, 'Guardar').click();
    await tick();
    expect(button(el, 'Generar con IA').disabled).toBeTrue();
    saved(true);
    await tick();
    expect(button(el, 'Generar con IA').disabled).toBeFalse();

    azure.validateTestPlan.and.rejectWith(new Error('El plan no existe'));
    button(el, 'Enviar a Azure').click();
    await tick();
    const planId = el.querySelector<HTMLInputElement>('#risk-azure-plan-id')!;
    planId.value = '123';
    planId.dispatchEvent(new Event('input'));
    await tick();
    button(el, 'Validar plan').click();
    await tick();
    expect(el.querySelector('.error-note')?.textContent).toContain('El plan no existe');
  });
});
