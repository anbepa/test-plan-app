/** Riesgo del plan listo para la Matriz de Riesgos de Azure (pestaña Riesgos del plan). */
export interface PlanRisk {
  probabilidadDe: string;
  puedeOcurrir: string;
  loQuePodriaOcasionar: string;
  /** 1 a 5. */
  impactLevel: number;
  /** 25, 50, 75 o 100. */
  probabilityLevel: number;
  positiveScenarios: string[];
  alternateScenarios: string[];
}

/** Datos que pide la Matriz de Riesgos. Se editan en Configuración. */
export interface RiskMatrixConfig {
  appCode: string;
  repositoryName: string;
  repositoryTable: string;
  responsible: string;
}

export const EMPTY_RISK_MATRIX: RiskMatrixConfig = {
  appCode: '',
  repositoryName: '',
  repositoryTable: '',
  responsible: '',
};

export function toRiskMatrixConfig(raw: unknown): RiskMatrixConfig {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<RiskMatrixConfig>;
  return {
    appCode: String(value.appCode ?? ''),
    repositoryName: String(value.repositoryName ?? ''),
    repositoryTable: String(value.repositoryTable ?? ''),
    responsible: String(value.responsible ?? ''),
  };
}

/** Texto del riesgo como lo pide la plantilla del banco. */
export function riskSentence(risk: PlanRisk): string {
  return `Probabilidad de ${risk.probabilidadDe.replace(/^probabilidad de\s*/i, '')}, que puede ocurrir por ${risk.puedeOcurrir.replace(/^(puede ocurrir|que puede ocurrir)( por)?\s*/i, '')}, lo que podría ocasionar ${risk.loQuePodriaOcasionar.replace(/^lo que podr[ií]a ocasionar\s*/i, '')}`;
}

/** Clasificación del riesgo (impacto x probabilidad). */
export function riskClassification(risk: PlanRisk): string {
  const score = ((Number(risk.impactLevel) || 0) * (Number(risk.probabilityLevel) || 0)) / 100;
  if (score >= 3) return 'Alto';
  if (score >= 1.5) return 'Medio';
  return 'Bajo';
}

/** Faltantes de la configuración (vacío = lista para usar). */
export function riskMatrixMissing(config: RiskMatrixConfig): string[] {
  const missing: string[] = [];
  if (!config.appCode.trim()) missing.push('código de aplicación');
  if (!config.responsible.trim()) missing.push('responsable');
  return missing;
}

export interface RiskMatrixScenarioPayload {
  uid: string;
  description: string;
  type_of_scenario: string;
}

/** Cuerpo que espera la Matriz de Riesgos, igual al que envía la extensión de Azure. */
export interface RiskMatrixPayload {
  id_riesgo: string;
  fecha_identificacion_riesgo: string;
  nombre_responsable: string;
  descripcion: string;
  escenarios_positivos_unidos: string;
  escenarios_negativos_unidos: string;
  codigo_aplicacion: string;
  repository_name: string;
  id_testplan: string;
  escenarios_positivos: RiskMatrixScenarioPayload[];
  escenarios_negativos: RiskMatrixScenarioPayload[];
  clasificacion_riesgo: string;
  repository_table: string;
}

/** Arma un cuerpo por riesgo. `now` y `uid` se inyectan para poder probarlo. */
export function buildRiskMatrixPayloads(
  risks: readonly PlanRisk[],
  planId: string,
  config: RiskMatrixConfig,
  now: Date = new Date(),
  uid: () => string = () => globalThis.crypto.randomUUID(),
): RiskMatrixPayload[] {
  const date = `${now.getDate()}/${now.getMonth() + 1}/${now.getFullYear()}`;
  const scenarios = (list: readonly string[]) =>
    list
      .filter((d) => String(d || '').trim())
      .map((description) => ({ uid: uid(), description: description.trim(), type_of_scenario: 'Manual' }));
  return risks.map((risk, i) => {
    const positives = scenarios(risk.positiveScenarios || []);
    const negatives = scenarios(risk.alternateScenarios || []);
    return {
      id_riesgo: String(now.getTime() + i),
      fecha_identificacion_riesgo: date,
      nombre_responsable: config.responsible.trim(),
      descripcion: riskSentence(risk),
      escenarios_positivos_unidos: positives.map((s) => s.description).join(' // '),
      escenarios_negativos_unidos: negatives.map((s) => s.description).join(' // '),
      codigo_aplicacion: config.appCode.trim(),
      repository_name: (config.repositoryName || config.appCode).trim(),
      id_testplan: planId,
      escenarios_positivos: positives,
      escenarios_negativos: negatives,
      clasificacion_riesgo: riskClassification(risk),
      repository_table: config.repositoryTable.trim(),
    };
  });
}
