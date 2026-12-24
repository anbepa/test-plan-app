import { BackdropDirective } from '@shared/directives/backdrop.directive';
import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  ChangeDetectorRef,
  OnDestroy,
  inject,
  input,
  output,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { TestRun, HUData, PlanExecution } from '@domain/models/hu-data.model';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { ToastService } from '@core/services/toast.service';
import { SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-evidence-download-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [BackdropDirective, CommonModule],
  templateUrl: './evidence-download-modal.component.html',
  styleUrl: './evidence-download-modal.component.scss',
})
export class EvidenceDownloadModalComponent implements OnInit, OnDestroy {
  private exportService = inject(ExportService);
  private toastService = inject(ToastService);
  private serenityReportService = inject(SerenityReportService);
  private cdr = inject(ChangeDetectorRef);

  readonly isOpen = input(false);
  readonly testRun = input<TestRun | null>(null);
  readonly execution = input<PlanExecution | null>(null);
  readonly huData = input<HUData | null>(null);
  /** Cuando es true, el componente renderiza solo el contenido (sin backdrop ni header propios), para ser embebido en un modal contenedor. */
  readonly embedded = input(false);
  readonly closeRequested = output<void>();
  readonly openSerenityHistoryRequested = output<void>();

  isDownloading = false;
  downloadingFormat: 'word' | 'pdf' | 'excel' | 'serenity' | null = null;
  downloadProgressMessage = '';
  downloadProgressPercent = 0;
  serenityHistoryCount = 0;
  serenityDispatched = false;
  serenityStatusMessage = '';
  private serenityStatusTimer: ReturnType<typeof setInterval> | null = null;

  get effectiveTestRun(): TestRun | null {
    const testRun = this.testRun();
    if (testRun) return testRun;
    const execution = this.execution();
    if (!execution) return null;
    return {
      id: execution.id,
      executionId: execution.id,
      name: execution.huTitle || 'Reporte',
      huId: execution.huId || '',
      huTitle: execution.huTitle || '',
      testPlanId: '',
      testPlanTitle: '',
      status: 'In Progress',
      notes: '',
      tags: [],
      milestone: '',
      selectedTestCaseIds: [],
      includeAllTestCases: true,
      totalTestCases: 0,
      completedTestCases: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as TestRun;
  }

  async ngOnInit(): Promise<void> {
    try {
      this.serenityHistoryCount = (await this.serenityReportService.loadHistory(this.execution()?.id)).length;
    } catch {
      this.serenityHistoryCount = 0;
    }
    this.serenityDispatched = false;
    this.cdr.markForCheck();
  }

  ngOnDestroy(): void {
    this.stopSerenityStatusPolling();
    this.serenityReportService.stopPolling();
  }

  openSerenityHistory(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.openSerenityHistoryRequested.emit();
  }

  closeModal(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.closeRequested.emit();
  }

  async downloadWord(): Promise<void> {
    const execution = this.execution();
    if (!execution) {
      this.toastService.warning('No hay información disponible para descargar');
      return;
    }

    this.isDownloading = true;
    this.downloadingFormat = 'word';
    this.downloadProgressMessage = 'Generando documento Word...';
    this.downloadProgressPercent = 0;
    this.cdr.detectChanges();

    try {
      await this.exportService.exportExecutionToDOCX(execution, this.huData(), (current, total) => {
        this.downloadProgressPercent = Math.round((current / total) * 100);
        this.cdr.detectChanges();
      });
      this.toastService.success('Documento Word descargado exitosamente');
    } catch (error) {
      logError('Error downloading Word', error);
      this.toastService.error('Error al descargar documento Word: ' + describeError(error, 'Error desconocido'));
    } finally {
      this.isDownloading = false;
      this.downloadingFormat = null;
      this.downloadProgressMessage = '';
      this.downloadProgressPercent = 0;
      this.cdr.detectChanges();
    }
  }

  async downloadPDF(): Promise<void> {
    const execution = this.execution();
    if (!execution) {
      this.toastService.warning('No hay información disponible para descargar');
      return;
    }

    this.isDownloading = true;
    this.downloadingFormat = 'pdf';
    this.downloadProgressMessage = 'Generando documento PDF...';
    this.downloadProgressPercent = 0;
    this.cdr.detectChanges();

    try {
      await this.exportService.exportExecutionToPDF(execution, this.huData(), (current, total) => {
        this.downloadProgressPercent = Math.round((current / total) * 100);
        this.cdr.detectChanges();
      });
      this.toastService.success('Documento PDF descargado exitosamente');
    } catch (error) {
      logError('Error downloading PDF', error);
      this.toastService.error('Error al descargar documento PDF: ' + describeError(error, 'Error desconocido'));
    } finally {
      this.isDownloading = false;
      this.downloadingFormat = null;
      this.downloadProgressMessage = '';
      this.downloadProgressPercent = 0;
      this.cdr.detectChanges();
    }
  }

  async downloadExcel(): Promise<void> {
    const execution = this.execution();
    if (!execution) {
      this.toastService.warning('No hay información disponible para descargar');
      return;
    }

    this.isDownloading = true;
    this.downloadingFormat = 'excel';
    this.downloadProgressMessage = 'Generando documento Excel...';
    this.downloadProgressPercent = 0;
    this.cdr.detectChanges();

    try {
      await this.exportService.exportExecutionToXLSX(execution, this.huData(), (current, total) => {
        this.downloadProgressPercent = Math.round((current / total) * 100);
        this.cdr.detectChanges();
      });
      this.toastService.success('Documento Excel descargado exitosamente');
    } catch (error) {
      logError('Error downloading Excel', error);
      this.toastService.error('Error al descargar documento Excel: ' + describeError(error, 'Error desconocido'));
    } finally {
      this.isDownloading = false;
      this.downloadingFormat = null;
      this.downloadProgressMessage = '';
      this.downloadProgressPercent = 0;
      this.cdr.detectChanges();
    }
  }

  async downloadSerenity(): Promise<void> {
    const run = this.effectiveTestRun;
    if (!run) {
      this.toastService.warning('No hay ejecución disponible');
      return;
    }

    if (!run.executionId) {
      this.toastService.warning('Ejecuta esta prueba y carga evidencias antes de generar el reporte.');
      return;
    }

    if (this.isDownloading && this.downloadingFormat === 'serenity') return;

    this.isDownloading = true;
    this.downloadingFormat = 'serenity';
    this.downloadProgressMessage = 'Enviando a pipeline de Azure...';
    this.serenityStatusMessage = 'Preparando reporte...';
    this.startSerenityStatusPolling();
    this.cdr.detectChanges();

    try {
      this.serenityReportService.backend = 'azure';
      await this.serenityReportService.generateReport(run, { autoDetectBackend: false });

      this.stopSerenityStatusPolling();
      this.isDownloading = false;
      this.downloadingFormat = null;
      this.serenityStatusMessage = '';
      this.serenityDispatched = true;
      this.toastService.success('Reporte Serenity enviado a Azure DevOps');
      this.serenityHistoryCount = (await this.serenityReportService.loadHistory(this.execution()?.id)).length;
      this.cdr.detectChanges();
      // Abrir automáticamente la trazabilidad del reporte recién generado
      this.openSerenityHistory();
    } catch (error) {
      this.stopSerenityStatusPolling();
      this.isDownloading = false;
      this.downloadingFormat = null;
      this.serenityStatusMessage = '';
      logError('Error starting Serenity report', error);
      this.toastService.error('Error al iniciar generación Serenity: ' + describeError(error, 'Error desconocido'));
      this.cdr.detectChanges();
    }
  }

  /**
   * Refresca periódicamente el mensaje de estado del servicio Serenity mientras
   * se genera el reporte, para que el usuario vea el avance real (descarga de
   * evidencias, empaquetado, subida) en lugar de un spinner sin contexto.
   */
  private startSerenityStatusPolling(): void {
    this.stopSerenityStatusPolling();
    this.serenityStatusTimer = setInterval(() => {
      const msg = this.serenityReportService.state?.statusMessage;
      if (msg) {
        this.serenityStatusMessage = msg;
        this.cdr.detectChanges();
      }
    }, 300);
  }

  private stopSerenityStatusPolling(): void {
    if (this.serenityStatusTimer) {
      clearInterval(this.serenityStatusTimer);
      this.serenityStatusTimer = null;
    }
  }
}
