import type { HUData, PlanExecution } from '@domain/models/hu-data.model';
import type { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { exportExecutionToDOCX, exportToDOCX } from './docx-exporter';
import { exportExecutionToPDF, exportScenariosToPDF } from './pdf-exporter';
import { exportExecutionToXLSX } from './xlsx-exporter';

type ProgressFn = (current: number, total: number) => void;

/**
 * Implementación pesada de las exportaciones (DOCX, PDF, XLSX); cada formato vive en su archivo.
 * Se carga bajo demanda desde ExportService con import() dinámico para que
 * exceljs, docx y jspdf no formen parte de los chunks de las pantallas.
 */
export class ExportEngine {
  constructor(private storageService: ExecutionStorageService) {}

  exportScenariosToPDF(hu: HUData, planTitle?: string): void {
    exportScenariosToPDF(hu, planTitle);
  }

  exportToDOCX(hu: HUData): Promise<void> {
    return exportToDOCX(hu);
  }

  exportExecutionToDOCX(
    execution: PlanExecution,
    hu: HUData | null,
    onProgress?: ProgressFn,
    returnBlob = false,
  ): Promise<void | Blob> {
    return exportExecutionToDOCX(this.storageService, execution, hu, onProgress, returnBlob);
  }

  exportExecutionToPDF(
    execution: PlanExecution,
    hu: HUData | null,
    onProgress?: ProgressFn,
    returnBlob = false,
  ): Promise<void | Blob> {
    return exportExecutionToPDF(this.storageService, execution, hu, onProgress, returnBlob);
  }

  exportExecutionToXLSX(
    execution: PlanExecution,
    hu: HUData | null,
    onProgress?: ProgressFn,
    returnBlob = false,
  ): Promise<void | Blob> {
    return exportExecutionToXLSX(this.storageService, execution, hu, onProgress, returnBlob);
  }
}
