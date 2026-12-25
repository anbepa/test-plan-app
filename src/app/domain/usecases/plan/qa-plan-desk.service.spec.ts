import { TestBed } from '@angular/core/testing';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { ScenarioExportGateway } from '@domain/models/scenario-export/gateway/scenario-export.gateway';
import { QaPlanDeskService } from './qa-plan-desk.service';

function setup() {
  const database = jasmine.createSpyObj<DatabaseService>('database', [
    'getTestPlanById',
    'updateTestPlan',
    'getRiskStrategyByTestPlanId',
    'upsertRiskStrategy',
  ]);
  database.getTestPlanById.and.resolveTo({ id: 'p-1', title: 'Plan', strategy: 'Manual' } as never);
  database.updateTestPlan.and.resolveTo(true as never);
  database.getRiskStrategyByTestPlanId.and.resolveTo({ risk_data: { probabilidadDe: 'falla', impacto: '3' } } as never);
  database.upsertRiskStrategy.and.resolveTo(true as never);
  const exporter = jasmine.createSpyObj<ScenarioExportGateway>('exporter', [
    'exportToDOCX',
    'exportScenariosToPDF',
    'exportToCSV',
  ]);
  const mapper = jasmine.createSpyObj<TestPlanMapperService>('mapper', ['mapDbTestPlanToHUList']);
  mapper.mapDbTestPlanToHUList.and.returnValue([
    { id: '81', dbUuid: 'us', title: 'HU', detailedTestCases: [{}] } as never,
  ]);
  TestBed.configureTestingModule({
    providers: [
      QaPlanDeskService,
      { provide: DatabaseService, useValue: database },
      { provide: ScenarioExportGateway, useValue: exporter },
      { provide: TestPlanMapperService, useValue: mapper },
    ],
  });
  return { desk: TestBed.inject(QaPlanDeskService), database, exporter };
}

describe('QaPlanDeskService', () => {
  it('updateSections lista el antes → después y con dryRun no guarda', async () => {
    const { desk, database } = setup();
    const lines = await desk.updateSections('p-1', { strategy: 'Manual + API', assumptions: 'Datos listos' }, true);
    expect(lines).toEqual(['Estrategia: «Manual» → «Manual + API»', 'Supuestos: «(vacío)» → «Datos listos»']);
    expect(database.updateTestPlan).not.toHaveBeenCalled();
    await desk.updateSections('p-1', { strategy: 'Manual + API' });
    expect(database.updateTestPlan).toHaveBeenCalledWith('p-1', { strategy: 'Manual + API' });
  });

  it('updateSections sin cambios reales falla', async () => {
    const { desk } = setup();
    await expectAsync(desk.updateSections('p-1', { strategy: 'Manual' })).toBeRejectedWithError(/No hay cambios/);
  });

  it('updateRisk combina con lo guardado', async () => {
    const { desk, database } = setup();
    const result = await desk.updateRisk('p-1', { impacto: 4, probabilidad: 75 });
    const saved = database.upsertRiskStrategy.calls.mostRecent().args[1];
    expect(saved).toEqual(
      jasmine.objectContaining({
        probabilidadDe: 'falla',
        impacto: '4 - Alto',
        probabilidad: '75% - Gran posibilidad de ocurrir',
      }),
    );
    expect(result.summary).toContain('Impacto 4 - Alto · Probabilidad 75%');
    expect(result.missing.length).toBeGreaterThan(0);
  });

  it('readSections trae cada sección, también las vacías, y la estrategia de riesgos', async () => {
    const { desk } = setup();
    const sections = new Map((await desk.readSections('p-1')).map((s) => [s.label, s.text]));
    expect(sections.get('Estrategia')).toBe('Manual');
    expect(sections.get('Supuestos')).toBe('');
    expect(sections.get('Estrategia de riesgos')).toContain('probabilidad de falla');
  });

  it('exportScenarios usa el exportador del formato', async () => {
    const { desk, exporter } = setup();
    await desk.exportScenarios('p-1', '81', 'csv');
    expect(exporter.exportToCSV).toHaveBeenCalled();
    await expectAsync(desk.exportScenarios('p-1', '99', 'pdf')).toBeRejectedWithError(/no está en el plan/);
  });
});
