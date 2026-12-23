import type { TestRun } from '@domain/models/hu-data.model';

/** Lanza el reporte Serenity de una ejecución y expone su último estado. */
export abstract class SerenityReportGateway {
  abstract generateReport(testRun: TestRun): Promise<unknown>;
  abstract readonly state: { phase?: string; message?: string; error?: string };
}
