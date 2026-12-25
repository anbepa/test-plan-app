import { Injectable, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { PlanExecution } from '@domain/models/hu-data.model';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';
import { EvidenceFormat, EvidenceSource, OFFICE_FORMATS, OfficeFormat, runOf } from './evidence-formats';

/** Genera los documentos de la ejecución: los descarga o los entrega para cargarlos. */
@Injectable()
export class EvidenceDownloadStore {
  private readonly exporter = inject(ExportService);
  private readonly serenity = inject(SerenityReportService);
  private readonly toast = inject(ToastService);

  /** Formato que se está generando. */
  readonly generating = signal<EvidenceFormat | null>(null);

  async download(format: OfficeFormat, source: EvidenceSource): Promise<void> {
    const { name } = OFFICE_FORMATS.find(({ id }) => id === format)!;
    this.generating.set(format);
    try {
      await this.export(format, source, false);
      this.toast.success(`Documento ${name} descargado exitosamente`);
    } catch (error) {
      logError(`Error al descargar ${name}`, error);
      this.toast.error(`Error al descargar documento ${name}: ${describeError(error, 'Error desconocido')}`);
    } finally {
      this.generating.set(null);
    }
  }

  /** El documento listo para adjuntarlo, sin descargarlo. */
  async createFile(format: OfficeFormat, source: EvidenceSource): Promise<Blob> {
    return (await this.export(format, source, true)) as Blob;
  }

  /** Envía la ejecución al pipeline que genera el reporte Serenity. Devuelve si quedó en marcha. */
  async generateSerenity(execution: PlanExecution): Promise<boolean> {
    this.generating.set('serenity');
    try {
      await this.serenity.generateReport(runOf(execution));
      this.toast.success('Reporte Serenity enviado a Azure DevOps');
      return true;
    } catch (error) {
      logError('Error al iniciar el reporte Serenity', error);
      this.toast.error('Error al iniciar generación Serenity: ' + describeError(error, 'Error desconocido'));
      return false;
    } finally {
      this.generating.set(null);
    }
  }

  private export(format: OfficeFormat, { execution, hu }: EvidenceSource, asBlob: boolean): Promise<Blob | void> {
    switch (format) {
      case 'word':
        return this.exporter.exportExecutionToDOCX(execution, hu, undefined, asBlob);
      case 'pdf':
        return this.exporter.exportExecutionToPDF(execution, hu, undefined, asBlob);
      case 'excel':
        return this.exporter.exportExecutionToXLSX(execution, hu, undefined, asBlob);
    }
  }
}
