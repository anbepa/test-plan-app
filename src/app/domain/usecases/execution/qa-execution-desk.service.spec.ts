import { TestBed } from '@angular/core/testing';
import { SessionService } from '@core/auth/session.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { TestRunGateway, type TestRunRecord } from '@domain/models/test-run/gateway/test-run.gateway';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { SerenityReportGateway } from '@domain/models/serenity-report/gateway/serenity-report.gateway';
import type { DetailedTestCase, HUData, PlanExecution } from '@domain/models/hu-data.model';
import type { ExecutionSummary } from '@domain/models/execution-records/gateway/execution-records.gateway';
import { QaExecutionDeskService, runCases } from './qa-execution-desk.service';

const CASES = [
  { dbId: 'tc-1', title: 'Login ok', steps: [] },
  { dbId: 'tc-2', title: 'Login error', steps: [] },
] as unknown as DetailedTestCase[];
const HU = { id: '8104789', dbUuid: 'us-1', title: 'Saldo', detailedTestCases: CASES } as unknown as HUData;
const RECORD: TestRunRecord = {
  id: 'tr-1',
  user_id: 'u1',
  hu_id: '8104789',
  hu_title: 'Saldo',
  test_plan_id: 'p-1',
  test_plan_title: 'Plan',
  name: 'Regresión',
  status: 'Pending',
  include_all_test_cases: true,
  total_test_cases: 2,
  completed_test_cases: 0,
};

function setup(records: TestRunRecord[] = [RECORD]) {
  const runs = jasmine.createSpyObj<TestRunGateway>('runs', [
    'listByUser',
    'create',
    'linkExecution',
    'updateProgress',
  ]);
  runs.listByUser.and.resolveTo(records);
  const storage = jasmine.createSpyObj<ExecutionStorageService>('storage', [
    'getExecution',
    'createPlanExecution',
    'saveExecutionNow',
    'saveImage',
    'getExecutionSummaries',
  ]);
  storage.getExecutionSummaries.and.resolveTo([]);
  storage.createPlanExecution.and.callFake(
    (huId: string, huTitle: string, cases: DetailedTestCase[]) =>
      ({
        id: 'exec_new',
        huId,
        huTitle,
        testCases: cases.map((tc) => ({ title: tc.title, status: 'pending', steps: [] })),
      }) as unknown as PlanExecution,
  );
  const database = jasmine.createSpyObj<DatabaseService>('database', ['getTestPlanById', 'getUserStoryCustomIds']);
  database.getUserStoryCustomIds.and.resolveTo({ 'us-1': '8104789' });
  database.getTestPlanById.and.resolveTo({ id: 'p-1', title: 'Plan' } as never);
  const mapper = jasmine.createSpyObj<TestPlanMapperService>('mapper', ['mapDbTestPlanToHUList']);
  mapper.mapDbTestPlanToHUList.and.returnValue([HU]);
  const serenity = { state: { phase: 'idle' }, generateReport: jasmine.createSpy('generateReport').and.resolveTo() };
  TestBed.configureTestingModule({
    providers: [
      QaExecutionDeskService,
      { provide: TestRunGateway, useValue: runs },
      { provide: ExecutionStorageService, useValue: storage },
      { provide: DatabaseService, useValue: database },
      { provide: TestPlanMapperService, useValue: mapper },
      { provide: SerenityReportGateway, useValue: serenity },
      { provide: SessionService, useValue: { requireUserId: async () => 'u1' } },
    ],
  });
  return { desk: TestBed.inject(QaExecutionDeskService), runs, storage, serenity, database };
}

describe('QaExecutionDeskService', () => {
  it('runCases respeta los escenarios elegidos', () => {
    expect(runCases(RECORD, HU).length).toBe(2);
    expect(runCases({ ...RECORD, include_all_test_cases: false, selected_test_case_ids: ['tc-2'] }, HU)).toEqual([
      CASES[1],
    ]);
  });

  it('listRuns muestra el avance real de la ejecución, como la pantalla, y cuántos fallaron', async () => {
    const { desk, storage } = setup([{ ...RECORD, execution_id: 'exec_1', completed_test_cases: 1 }]);
    storage.getExecutionSummaries.and.resolveTo([
      { id: 'exec_1', statuses: ['completed', 'failed'] } as unknown as ExecutionSummary,
    ]);
    const [run] = await desk.listRuns();
    expect([run.status, run.completed, run.total, run.failed]).toEqual(['Failed', 1, 2, 1]);
    storage.getExecutionSummaries.and.rejectWith(new Error('sin red'));
    expect((await desk.listRuns())[0].completed).toBe(1);
  });

  it('getRun lee los resultados aunque el plan o la HU ya no existan, y cuenta las evidencias', async () => {
    const { desk, storage, database } = setup([{ ...RECORD, execution_id: 'exec_1' }]);
    storage.getExecution.and.resolveTo({
      id: 'exec_1',
      testCases: [{ title: 'Login ok', status: 'failed', steps: [{ evidences: [{}, {}] }, {}] }],
    } as unknown as PlanExecution);
    database.getTestPlanById.and.resolveTo(null);
    const run = await desk.getRun('tr-1');
    expect(run.orphan).toBeTrue();
    expect(run.status).toBe('Failed');
    expect(run.cases[0]).toEqual(jasmine.objectContaining({ status: 'failed', evidences: 2 }));
    storage.getExecution.and.resolveTo(null);
    await expectAsync(desk.getRun('tr-1')).toBeRejectedWithError(/ya no existe/);
  });

  it('createRun guarda el Test Run con los escenarios por número', async () => {
    const { desk, runs } = setup();
    const run = await desk.createRun({ planId: 'p-1', huId: '8104789', name: ' R1 ', cases: [2] });
    const saved = runs.create.calls.mostRecent().args[0];
    expect(saved.id).toMatch(/^tr-[0-9a-f]{12}$/);
    // Igual que la pantalla: el Test Run guarda el uuid de la HU (si no, la ejecución sale vacía).
    expect(saved.hu_id).toBe('us-1');
    expect(run.huId).toBe('8104789');
    expect(saved.selected_test_case_ids).toEqual(['tc-2']);
    expect(saved.include_all_test_cases).toBeFalse();
    expect(run.total).toBe(1);
    expect(run.name).toBe('R1');
  });

  it('createRun rechaza números de escenario que no existen', async () => {
    const { desk, runs } = setup();
    await expectAsync(desk.createRun({ planId: 'p-1', huId: '8104789', name: 'R', cases: [5] })).toBeRejectedWithError(
      /2 escenarios/,
    );
    expect(runs.create).not.toHaveBeenCalled();
  });

  describe('addEvidence', () => {
    const file = { name: 'app.log', type: '', base64: btoa('uno\ndos') };
    const item = { file, kind: 'text' as const, case: 1, step: 2 };
    const saved = () =>
      ({
        id: 'exec_1',
        testCases: [
          {
            title: 'Login ok',
            status: 'completed',
            steps: [
              { stepId: 's1', evidences: [] },
              { stepId: 's2', evidences: [{ id: 'x', fileName: 'vieja.png' }] },
            ],
          },
        ],
      }) as unknown as PlanExecution;

    it('agrega el archivo al paso, en la carpeta de la ejecución y sin tocar lo que ya tenía', async () => {
      const { desk, storage, runs } = setup([{ ...RECORD, execution_id: 'exec_1' }]);
      storage.getExecution.and.resolveTo(saved());
      const result = await desk.addEvidence('tr-1', [item]);
      expect(result).toEqual({ saved: ['CP1 · paso 2 ← «app.log»'], failed: [] });
      expect(storage.saveImage).toHaveBeenCalledWith(jasmine.objectContaining({ stepId: 's2' }), 'exec_1');
      const [tc] = storage.saveExecutionNow.calls.mostRecent().args[0].testCases;
      expect(tc.steps[1].evidences.map((e) => e.fileName)).toEqual(['vieja.png', 'app.log']);
      expect(tc.status).toBe('completed');
      expect(runs.linkExecution).not.toHaveBeenCalled();
    });

    it('lo que no se pudo subir no queda anotado en la ejecución', async () => {
      const { desk, storage } = setup([{ ...RECORD, execution_id: 'exec_1' }]);
      storage.getExecution.and.resolveTo(saved());
      storage.saveImage.and.rejectWith(new Error('sin red'));
      const result = await desk.addEvidence('tr-1', [item]);
      expect(result.failed[0]).toContain('sin red');
      expect(storage.saveExecutionNow).not.toHaveBeenCalled();
    });

    it('con dryRun solo valida que el escenario y el paso existan', async () => {
      const { desk, storage } = setup([{ ...RECORD, execution_id: 'exec_1' }]);
      storage.getExecution.and.resolveTo(saved());
      expect((await desk.addEvidence('tr-1', [item], true)).saved.length).toBe(1);
      expect(storage.saveImage).not.toHaveBeenCalled();
      await expectAsync(desk.addEvidence('tr-1', [{ ...item, step: 9 }], true)).toBeRejectedWithError(/2 pasos/);
      await expectAsync(desk.addEvidence('tr-1', [{ ...item, case: 9 }], true)).toBeRejectedWithError(/1 escenarios/);
    });
  });

  it('si no se puede leer la ejecución guardada, no empieza otra encima', async () => {
    const { desk, storage, runs } = setup([{ ...RECORD, execution_id: 'exec_1' }]);
    storage.getExecution.and.callFake(async (_id, options) => {
      if (options?.throwOnError) throw new Error('sin conexión');
      return null;
    });
    await expectAsync(desk.updateResults('tr-1', [{ case: 1, status: 'completed' }])).toBeRejectedWithError(
      'sin conexión',
    );
    expect(storage.saveExecutionNow).not.toHaveBeenCalled();
    expect(runs.linkExecution).not.toHaveBeenCalled();
  });

  it('updateResults con dryRun no guarda nada', async () => {
    const { desk, storage, runs } = setup();
    const r = await desk.updateResults('tr-1', [{ case: 1, status: 'completed' }], true);
    expect(r.changes[0]).toContain('Pendiente → Pasó');
    expect(r).toEqual(jasmine.objectContaining({ status: 'In Progress', completed: 1, total: 2 }));
    expect(storage.saveExecutionNow).not.toHaveBeenCalled();
    expect(runs.updateProgress).not.toHaveBeenCalled();
  });

  it('updateResults crea la ejecución, la vincula y actualiza el progreso', async () => {
    const { desk, storage, runs } = setup();
    await desk.updateResults('tr-1', [
      { case: 1, status: 'completed' },
      { case: 2, status: 'completed', notes: 'ok' },
    ]);
    const saved = storage.saveExecutionNow.calls.mostRecent().args[0];
    expect(saved.testCases.map((tc) => tc.status)).toEqual(['completed', 'completed']);
    expect(saved.huDbUuid).toBe('us-1');
    expect(runs.linkExecution).toHaveBeenCalledWith('tr-1', 'u1', 'exec_new');
    expect(runs.updateProgress).toHaveBeenCalledWith('tr-1', 'u1', { status: 'Completed', completed: 2, total: 2 });
  });

  it('evidenceHandoff exige resultados y prepara la pantalla con el Test Plan', async () => {
    const { desk } = setup();
    await expectAsync(desk.evidenceHandoff('tr-1', 77)).toBeRejectedWithError(/no tiene resultados/);
    TestBed.resetTestingModule();
    const linked = setup([{ ...RECORD, execution_id: 'exec_1' }]);
    const handoff = await linked.desk.evidenceHandoff('tr-1', 77);
    expect(handoff.url).toBe('/viewer/execute-plan');
    expect(handoff.state).toEqual(
      jasmine.objectContaining({
        testRunId: 'tr-1',
        executionId: 'exec_1',
        evidencePlanId: '77',
        forceNewExecution: false,
      }),
    );
  });

  it('generateSerenity informa el error del servicio', async () => {
    const { desk, serenity } = setup([{ ...RECORD, execution_id: 'exec_1' }]);
    serenity.generateReport.and.callFake(async () => {
      serenity.state = { phase: 'error', error: 'Falta releaseId.' } as never;
    });
    await expectAsync(desk.generateSerenity('tr-1')).toBeRejectedWithError('Falta releaseId.');
  });

  it('un Test Run de otro usuario o inexistente no se encuentra', async () => {
    const { desk } = setup([]);
    await expectAsync(desk.getRun('tr-x')).toBeRejectedWithError(/No existe el Test Run/);
  });

  it('listRuns filtra por el número de Azure aunque el Test Run guarde el uuid', async () => {
    const { desk } = setup([
      { ...RECORD, hu_id: 'us-1' },
      { ...RECORD, id: 'tr-2', hu_id: 'us-9' },
    ]);
    const runs = await desk.listRuns('8104789');
    expect(runs.map((r) => r.id)).toEqual(['tr-1']);
    expect(runs[0].huId).toBe('8104789');
  });

  it('getRun avisa si la ejecución guardada quedó sin escenarios', async () => {
    const { desk, storage } = setup([{ ...RECORD, execution_id: 'exec_vacia' }]);
    storage.getExecution.and.resolveTo({ id: 'exec_vacia', testCases: [] } as never);
    await expectAsync(desk.getRun('tr-1')).toBeRejectedWithError(/quedó sin escenarios/);
  });
});
