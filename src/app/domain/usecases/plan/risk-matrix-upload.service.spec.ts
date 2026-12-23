import { TestBed } from '@angular/core/testing';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { PlanSettingsService } from './plan-settings.service';
import { RiskMatrixUploadService } from './risk-matrix-upload.service';
import { normalizeRiskStrategy, planRiskFromStrategy, riskStrategyMissing } from './risk-matrix';

const RISK = {
  probabilidadDe: 'fallo',
  puedeOcurrir: 'al guardar',
  loQuePodriaOcasionar: 'pérdida',
  impacto: '3',
  probabilidad: '2',
  positiveScenarios: ['p1', 'p2'],
  alternateScenarios: ['a1'],
};

function setup(riskData: unknown, configOk = true) {
  const database = {
    getRiskStrategyByTestPlanId: jasmine.createSpy().and.resolveTo(riskData ? { risk_data: riskData } : null),
  };
  const settings = {
    loadRiskMatrix: jasmine
      .createSpy()
      .and.resolveTo(
        configOk
          ? { appCode: 'APP', repositoryName: 'r', repositoryTable: 't', responsible: 'qa' }
          : { appCode: '', repositoryName: '', repositoryTable: '', responsible: '' },
      ),
  };
  const azure = {
    validateTestPlan: jasmine.createSpy().and.resolveTo(),
    createRiskMatrixEntries: jasmine.createSpy().and.resolveTo({ created: [1], skipped: [] }),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: DatabaseService, useValue: database },
      { provide: PlanSettingsService, useValue: settings },
      { provide: AzureDevOpsEvidenceService, useValue: azure },
    ],
  });
  return { service: TestBed.inject(RiskMatrixUploadService), azure };
}

describe('risk-matrix helpers', () => {
  it('normaliza datos incompletos y detecta lo que falta', () => {
    const r = normalizeRiskStrategy({ probabilidadDe: 'x' });
    expect(r.positiveScenarios).toEqual(['', '']);
    expect(r.alternateScenarios).toEqual(['']);
    expect(riskStrategyMissing(r)).toEqual([
      'descripción del riesgo',
      'impacto y probabilidad',
      '2 escenarios positivos',
      '1 escenario alterno',
    ]);
  });

  it('convierte la estrategia completa en riesgo del plan', () => {
    const r = normalizeRiskStrategy(RISK);
    expect(riskStrategyMissing(r)).toEqual([]);
    expect(planRiskFromStrategy(r)).toEqual(
      jasmine.objectContaining({ impactLevel: 3, probabilityLevel: 2, positiveScenarios: ['p1', 'p2'] }),
    );
  });
});

describe('RiskMatrixUploadService', () => {
  it('sin estrategia guardada no llama a Azure', async () => {
    const { service, azure } = setup(null);
    await expectAsync(service.upload(5, 'p')).toBeRejectedWithError(/no tiene estrategia/);
    expect(azure.createRiskMatrixEntries).not.toHaveBeenCalled();
  });

  it('con estrategia incompleta explica lo que falta', async () => {
    const { service, azure } = setup({ probabilidadDe: 'x' });
    await expectAsync(service.upload(5, 'p')).toBeRejectedWithError(/le falta/);
    expect(azure.validateTestPlan).not.toHaveBeenCalled();
  });
});

describe('RiskMatrixUploadService (completo)', () => {
  it('sin configuración de la matriz no llama a Azure', async () => {
    const { service, azure } = setup(RISK, false);
    await expectAsync(service.upload(5, 'p')).toBeRejectedWithError(/Falta configurar/);
    expect(azure.createRiskMatrixEntries).not.toHaveBeenCalled();
  });

  it('valida el plan y crea las entradas', async () => {
    const { service, azure } = setup(RISK);
    expect(await service.upload(5, 'p')).toEqual({ created: 1, skipped: 0 });
    expect(azure.validateTestPlan).toHaveBeenCalledWith('5');
    expect(azure.createRiskMatrixEntries.calls.mostRecent().args[0]).toBe('5');
  });
});
