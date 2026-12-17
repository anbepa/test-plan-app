import { PlanRisk, buildRiskMatrixPayloads, riskMatrixMissing } from './risk-matrix';

const risk: PlanRisk = {
  probabilidadDe: 'que el reporte omita el número del recaudo',
  puedeOcurrir: 'un mapeo incompleto del campo',
  loQuePodriaOcasionar: 'conciliaciones erradas',
  impactLevel: 4,
  probabilityLevel: 50,
  positiveScenarios: ['1 - Verificar A', '1 - Verificar B'],
  alternateScenarios: ['1 - Verificar C'],
};

describe('risk-matrix', () => {
  it('arma el cuerpo que espera la Matriz de Riesgos', () => {
    let n = 0;
    const config = {
      appCode: 'NU0139001',
      repositoryName: '',
      repositoryTable: 'NU0139001_SAF_ms_income',
      responsible: 'QA',
    };
    const [p] = buildRiskMatrixPayloads([risk], '7695070', config, new Date(2026, 11, 10, 10, 0, 0), () => `u${++n}`);
    expect(p.fecha_identificacion_riesgo).toBe('10/12/2026');
    expect(p.id_testplan).toBe('7695070');
    expect(p.repository_name).toBe('NU0139001');
    expect(p.descripcion).toMatch(/^Probabilidad de que el reporte/);
    expect(p.clasificacion_riesgo).toBe('Medio');
    expect(p.escenarios_positivos_unidos).toBe('1 - Verificar A // 1 - Verificar B');
    expect(p.escenarios_negativos.length).toBe(1);
  });

  it('pide código de aplicación y responsable', () => {
    expect(riskMatrixMissing({ appCode: '', repositoryName: '', repositoryTable: '', responsible: ' ' })).toEqual([
      'código de aplicación',
      'responsable',
    ]);
  });
});
