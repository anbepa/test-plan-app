import { TestBed } from '@angular/core/testing';
import { DatabaseService } from '@core/database/database.service';
import { TestPlanMapperService } from '@core/database/test-plan-mapper.service';
import { GeneralSectionsConfigService } from '@core/services/general-sections-config.service';
import { TestPlanCreationService, TestPlanDraft } from './test-plan-creation.service';
import type { HUData } from '@shared/models/hu-data.model';

describe('TestPlanCreationService', () => {
  let service: TestPlanCreationService;
  let db: jasmine.SpyObj<DatabaseService>;
  let mapper: jasmine.SpyObj<TestPlanMapperService>;

  const hu = { id: 'HU1', title: 'Login' } as HUData;
  const draft: TestPlanDraft = {
    title: 'Plan',
    cellName: 'Celula',
    repositoryLink: 'repo',
    outOfScope: 'oos',
    strategy: 'est',
    limitations: 'lim',
    assumptions: 'sup',
    team: 'eq',
    userStories: [hu],
  };

  beforeEach(() => {
    db = jasmine.createSpyObj<DatabaseService>('DatabaseService', [
      'saveCompleteTestPlan',
      'smartUpdateTestPlan',
      'isReady',
    ]);
    mapper = jasmine.createSpyObj<TestPlanMapperService>('TestPlanMapperService', [
      'createDbTestPlan',
      'mapHUListToDbUserStories',
      'generateTestPlanTitle',
    ]);
    mapper.createDbTestPlan.and.returnValue({ id: 'nuevo', title: 'Plan' } as never);
    mapper.mapHUListToDbUserStories.and.returnValue([{ id: 'us' }] as never);
    TestBed.configureTestingModule({
      providers: [
        { provide: DatabaseService, useValue: db },
        { provide: TestPlanMapperService, useValue: mapper },
        { provide: GeneralSectionsConfigService, useValue: { getConfig: () => ({ planTitleTemplate: 'T-{hu}' }) } },
      ],
    });
    service = TestBed.inject(TestPlanCreationService);
  });

  it('create arma el plan con el mapper y lo guarda completo', async () => {
    db.saveCompleteTestPlan.and.resolveTo('nuevo');
    expect(await service.create(draft)).toBe('nuevo');
    expect(mapper.createDbTestPlan).toHaveBeenCalledWith('Plan', 'Celula', 'repo', 'oos', 'est', 'lim', 'sup', 'eq');
    expect(mapper.mapHUListToDbUserStories).toHaveBeenCalledWith([hu], 'nuevo');
    expect(db.saveCompleteTestPlan).toHaveBeenCalledWith(
      { id: 'nuevo', title: 'Plan' } as never,
      [{ id: 'us' }] as never,
    );
  });

  it('update no envía el id nuevo del plan y usa el existente', async () => {
    db.smartUpdateTestPlan.and.resolveTo(undefined as never);
    expect(await service.update('existente', draft)).toBe('existente');
    expect(mapper.mapHUListToDbUserStories).toHaveBeenCalledWith([hu], 'existente');
    expect(db.smartUpdateTestPlan).toHaveBeenCalledWith(
      'existente',
      { title: 'Plan' } as never,
      [{ id: 'us' }] as never,
    );
  });

  it('update sin id falla', async () => {
    await expectAsync(service.update('', draft)).toBeRejectedWithError(/ID del plan/);
  });

  it('planTitle usa la plantilla de Configuración', () => {
    mapper.generateTestPlanTitle.and.returnValue('T-HU1');
    expect(service.planTitle([hu])).toBe('T-HU1');
    expect(mapper.generateTestPlanTitle).toHaveBeenCalledWith([hu], 'T-{hu}');
  });

  it('isReady refleja la base de datos', () => {
    db.isReady.and.returnValue(true);
    expect(service.isReady()).toBeTrue();
  });
});
