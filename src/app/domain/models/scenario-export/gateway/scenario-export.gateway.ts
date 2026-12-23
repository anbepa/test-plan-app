import type { HUData } from '@domain/models/hu-data.model';

/** Descarga de los escenarios de una HU en Word, PDF o CSV. */
export abstract class ScenarioExportGateway {
  abstract exportToDOCX(hu: HUData): Promise<void>;
  abstract exportScenariosToPDF(hu: HUData, planTitle?: string): Promise<void>;
  abstract exportToCSV(hu: HUData): void;
}
