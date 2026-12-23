import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { CodeExplorerAgentService } from '@core/ai/code-explorer-agent.service';
import { CriteriaNormalizerService } from '@core/ai/criteria-normalizer.service';
import { ScenarioGenerationService } from '@core/ai/scenario-generation.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { WorkItemGateway } from '@domain/models/work-item/gateway/work-item.gateway';
import type { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { QaScenarioWorkbenchService, sprintOf } from './qa-scenario-workbench.service';
import { TestPlanCreationService } from './test-plan-creation.service';

const CASES = [
  {
    title: 'Consulta exitosa',
    preconditions: 'p',
    steps: [{ numero_paso: 1, accion: 'Ingresar' }],
    expectedResults: 'ok',
  },
  { title: 'Sin cuenta', preconditions: 'p', steps: [{ numero_paso: 1, accion: 'Ingresar' }], expectedResults: 'msg' },
] as DetailedTestCase[];

const SAVED_HU: HUData = {
  id: '111',
  dbUuid: 'us-111',
  title: 'HU guardada',
  sprint: 'S1',
  originalInput: { generationMode: 'text', description: 'd', acceptanceCriteria: 'c' },
  detailedTestCases: CASES,
};

function setup() {
  const azure = {
    getWorkItem: jasmine.createSpy('getWorkItem').and.resolveTo({
      id: 8104789,
      title: 'Consultar saldo',
      type: 'User Story',
      state: 'Active',
      iteration: 'Proyecto\\Sprint 10',
      description: 'Como cliente quiero ver mi saldo',
      acceptanceCriteria: 'Muestra el saldo',
      relations: [],
    }),
  };
  const normalizer = {
    normalize: jasmine.createSpy('normalize').and.resolveTo('CA-01 Muestra el saldo'),
    doubts: jasmine.createSpy('doubts').and.returnValue([]),
  };
  const explorer = {
    explore: jasmine
      .createSpy('explore')
      .and.returnValue(
        of({ type: 'tool', message: 'Leyendo Saldo.ts' }, { type: 'done', message: 'ok', context: 'CONTEXTO' }),
      ),
  };
  const generation = {
    generate: jasmine
      .createSpy('generate')
      .and.resolveTo({ scope: 'alcance', cases: CASES, titles: 't', coverageGap: [] }),
  };
  const creation = {
    newDraft: jasmine
      .createSpy('newDraft')
      .and.callFake(async (userStories: HUData[]) => ({ title: 'Plan HU', userStories })),
    create: jasmine.createSpy('create').and.resolveTo('plan-new'),
    update: jasmine.createSpy('update').and.resolveTo('plan-1'),
  };
  const dbPlan = { id: 'plan-1', title: 'Plan existente', cell_name: 'WAYRA', strategy: 's' };
  const database = {
    getTestPlanById: jasmine.createSpy('getTestPlanById').and.resolveTo(dbPlan),
    saveHuScenariosTransactional: jasmine.createSpy('saveHu').and.resolveTo({}),
  };
  const mapper = { mapDbTestPlanToHUList: jasmine.createSpy('map').and.callFake(() => [{ ...SAVED_HU }]) };
  TestBed.configureTestingModule({
    providers: [
      QaScenarioWorkbenchService,
      { provide: WorkItemGateway, useValue: azure },
      { provide: CriteriaNormalizerService, useValue: normalizer },
      { provide: CodeExplorerAgentService, useValue: explorer },
      { provide: ScenarioGenerationService, useValue: generation },
      { provide: TestPlanCreationService, useValue: creation },
      { provide: DatabaseService, useValue: database },
      { provide: TestPlanMapperService, useValue: mapper },
    ],
  });
  return { service: TestBed.inject(QaScenarioWorkbenchService), azure, explorer, generation, creation, database };
}

describe('QaScenarioWorkbenchService', () => {
  it('sprintOf toma el último tramo de la iteración', () => {
    expect(sprintOf('Proyecto\\Release\\Sprint 10')).toBe('Sprint 10');
    expect(sprintOf(undefined)).toBe('');
  });

  it('con contexto de código: interpreta criterios, explora la HU y genera como en manual', async () => {
    const { service, explorer, generation } = setup();
    const progress: string[] = [];
    const draft = await service.generate({ huId: 8104789, context: 'code' }, (m) => progress.push(m));
    expect(explorer.explore).toHaveBeenCalledWith(
      jasmine.objectContaining({
        target: null,
        workItemId: 8104789,
        mode: 'criteria-code',
        acceptanceCriteria: 'CA-01 Muestra el saldo',
      }),
    );
    expect(generation.generate).toHaveBeenCalledWith(
      jasmine.objectContaining({ codeContext: 'CONTEXTO', contextSource: 'criteria-code', technique: 'Automática' }),
    );
    expect(progress).toContain('Leyendo Saldo.ts');
    expect(draft).toEqual(jasmine.objectContaining({ huId: '8104789', sprint: 'Sprint 10', context: 'code' }));
    expect(service.draft(draft.id)?.cases.length).toBe(2);
  });

  it('solo criterios: no explora el código', async () => {
    const { service, explorer, generation } = setup();
    await service.generate({ huId: 8104789, context: 'criteria' }, () => undefined);
    expect(explorer.explore).not.toHaveBeenCalled();
    expect(generation.generate).toHaveBeenCalledWith(
      jasmine.objectContaining({ codeContext: '', contextSource: 'criteria' }),
    );
  });

  it('si el código no da contexto, falla con un mensaje claro (no genera a medias)', async () => {
    const { service, explorer, generation } = setup();
    explorer.explore.and.returnValue(of({ type: 'done', message: 'ok', context: '' }));
    await expectAsync(service.generate({ huId: 8104789, context: 'code' }, () => undefined)).toBeRejectedWithError(
      /contexto del código/,
    );
    expect(generation.generate).not.toHaveBeenCalled();
  });

  it('guarda un plan nuevo con el borrador y lo descarta de memoria', async () => {
    const { service, creation } = setup();
    const draft = await service.generate({ huId: 8104789, context: 'criteria' }, () => undefined);
    const saved = await service.saveToPlan({ draftIds: [draft.id] });
    expect(saved).toEqual({ planId: 'plan-new', title: 'Plan HU', created: true, userStories: ['8104789'] });
    const stories = creation.newDraft.calls.mostRecent().args[0] as HUData[];
    expect(stories[0].detailedTestCases?.length).toBe(2);
    expect(service.draft(draft.id)).toBeUndefined();
  });

  it('agrega la HU a un plan existente conservando sus secciones y HU', async () => {
    const { service, creation } = setup();
    const draft = await service.generate({ huId: 8104789, context: 'criteria' }, () => undefined);
    await service.saveToPlan({ draftIds: [draft.id], planId: 'plan-1' });
    const [planId, planDraft] = creation.update.calls.mostRecent().args;
    expect(planId).toBe('plan-1');
    expect(planDraft.cellName).toBe('WAYRA');
    expect(planDraft.userStories.map((h: HUData) => h.id)).toEqual(['111', '8104789']);
  });

  it('no agrega una HU que ya está en el plan', async () => {
    const { service, creation, azure } = setup();
    azure.getWorkItem.and.resolveTo({
      id: 111,
      title: 'x',
      type: 'User Story',
      state: 'A',
      description: 'd',
      acceptanceCriteria: 'c',
      relations: [],
    });
    const draft = await service.generate({ huId: 111, context: 'criteria' }, () => undefined);
    await expectAsync(service.saveToPlan({ draftIds: [draft.id], planId: 'plan-1' })).toBeRejectedWithError(
      /ya está en el plan/,
    );
    expect(creation.update).not.toHaveBeenCalled();
  });

  it('editPlanScenarios en simulación no guarda; aplicado guarda la matriz', async () => {
    const { service, database } = setup();
    const ops = [{ op: 'delete_case' as const, case: 2 }];
    const dry = await service.editPlanScenarios('plan-1', '111', ops, true);
    expect(dry.cases.length).toBe(1);
    expect(database.saveHuScenariosTransactional).not.toHaveBeenCalled();
    await service.editPlanScenarios('plan-1', '111', ops);
    expect(database.saveHuScenariosTransactional).toHaveBeenCalledWith('us-111', jasmine.any(Array));
  });

  it('no deja un plan sin HU', async () => {
    const { service, creation } = setup();
    await expectAsync(service.removeUserStory('plan-1', '111')).toBeRejectedWithError(/única HU/);
    expect(creation.update).not.toHaveBeenCalled();
  });
});
