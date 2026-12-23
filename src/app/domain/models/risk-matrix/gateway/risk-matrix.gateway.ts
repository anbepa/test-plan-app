/** Matriz de Riesgos de un plan de pruebas en Azure DevOps. */
export abstract class RiskMatrixGateway {
  /** Falla si el plan no existe o no se puede usar. */
  abstract validateTestPlan(planId: string): Promise<unknown>;
  abstract createRiskMatrixEntries(planId: string, risks: unknown[]): Promise<{ created: string[]; skipped: string[] }>;
}
