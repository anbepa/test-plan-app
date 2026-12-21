import { inject } from '@angular/core';
import { ExportService } from '@core/export/export.service';
import { SerenityReportService } from '@core/export/serenity-report.service';
import type { SerenityReportRecord } from '@core/export/serenity-report.service';
import { AzureDevOpsEvidenceService } from '@core/integrations/azure-devops-evidence.service';
import { errorMessage } from '@shared/utils/error-message';

import { EvidenceState } from './evidence.state';

/** Reportes: Word, PDF, Serenity, su historial y la publicación en Azure DevOps. */
export abstract class ReportExportState extends EvidenceState {
  private exportService = inject(ExportService);
  private serenityReportService = inject(SerenityReportService);
  private azureEvidenceService = inject(AzureDevOpsEvidenceService);
  /** Estado de progreso de exportación DOCX */
  isExporting = false;
  exportProgress = 0;
  // casos procesados
  exportTotal = 0;
  // total de casos
  /** Estado de exportación PDF */
  isExportingPdf = false;
  /** Estado de generacion de reporte Serenity remoto */
  isExportingSerenity = false;
  serenityReportPhase: string = '';
  serenityProgressPct = 0;
  showSerenityHistory = false;
  serenityHistory: SerenityReportRecord[] = [];
  /** Solo UI: muestra skeleton/spinner mientras se consulta el historial. */
  isLoadingSerenityHistory = false;
  // ── Vincular reporte a plan Azure DevOps ──
  attachingReportId: string | null = null;
  attachPlanIdInput = '';
  attachFileNameInput = '';
  isAttaching = false;
  /** Plan validado recientemente en el modal de subida de evidencias (para no pedirlo de nuevo). */
  lastValidatedPlanId = '';
  lastValidatedPlanTitle = '';
  /** URL del plan y reporte tras publicar evidencia desde el historial (para "Abrir en DevOps"). */
  lastAttachedPlanUrl = '';
  lastAttachedReportId: string | null = null;
  /** Test Plan de Azure que trae el Agente de QA: abre la carga de evidencias ya llena. */
  evidencePlanId = '';

  async exportToDOCX(): Promise<void> {
    if (!this.execution || this.isExporting) return;

    try {
      this.isExporting = true;
      this.exportProgress = 0;
      this.exportTotal = this.execution.testCases.length;
      this.cdr.markForCheck();

      await this.exportService.exportExecutionToDOCX(this.execution, this.hu, (current, total) => {
        this.exportProgress = current;
        this.exportTotal = total;
        this.cdr.markForCheck();
      });

      this.toastService.success('Ejecución exportada a DOCX exitosamente');
    } catch {
      this.toastService.error('Error al exportar la ejecución');
    } finally {
      this.isExporting = false;
      this.exportProgress = 0;
      this.exportTotal = 0;
      this.cdr.markForCheck();
    }
  }

  async exportToPDF(): Promise<void> {
    if (!this.execution || this.isExportingPdf) return;

    try {
      this.isExportingPdf = true;
      this.exportProgress = 0;
      this.exportTotal = this.execution.testCases.length;
      this.cdr.markForCheck();

      await this.exportService.exportExecutionToPDF(this.execution, this.hu, (current, total) => {
        this.exportProgress = current;
        this.exportTotal = total;
        this.cdr.markForCheck();
      });

      this.toastService.success('Ejecución exportada a PDF exitosamente');
    } catch {
      this.toastService.error('Error al exportar la ejecución a PDF');
    } finally {
      this.isExportingPdf = false;
      this.exportProgress = 0;
      this.exportTotal = 0;
      this.cdr.markForCheck();
    }
  }

  async downloadSerenityReport(): Promise<void> {
    if (!this.execution || this.isExportingSerenity) return;

    try {
      this.isExportingSerenity = true;
      this.serenityReportPhase = 'Iniciando...';
      this.cdr.markForCheck();

      // TEMP: forzado a azure
      this.serenityReportService.backend = 'azure';

      const run = {
        id: this.testRunId || this.execution.id,
        executionId: this.execution.id,
        name: this.execution.huTitle || 'Reporte Serenity',
        huTitle: this.execution.huTitle || '',
        testPlanTitle: this.testPlanTitle || '',
        status: '',
        completedTestCases: 0,
        totalTestCases: 0,
        createdAt: new Date().toISOString(),
      };

      // Monitorear estado en paralelo mientras generateReport se ejecuta
      const monitorInterval = setInterval(() => {
        const state = this.serenityReportService.state;
        const phaseLabels: Record<string, string> = {
          hydrating: state.statusMessage || 'Descargando evidencias...',
          building: state.statusMessage || 'Construyendo bundle...',
          dispatching: 'Enviando a workflow...',
          polling: 'Generando reporte...',
          downloading: 'Descargando...',
          done: 'Completado',
          error: state.error || 'Error',
        };
        this.serenityReportPhase = phaseLabels[state.phase] || state.statusMessage || state.phase;
        this.serenityProgressPct = state.hydrateProgress?.percentage ?? 0;
        this.cdr.markForCheck();

        if (state.phase === 'done' || state.phase === 'error') {
          clearInterval(monitorInterval);
        }
      }, 500);

      await this.serenityReportService.generateReport(run as any);

      const checkInterval = setInterval(() => {
        const state = this.serenityReportService.state;
        if (state.phase === 'done') {
          clearInterval(checkInterval);
          this.isExportingSerenity = false;
          this.serenityReportPhase = '';
          this.serenityProgressPct = 0;
          this.toastService.success('Reporte Serenity descargado');
          this.cdr.markForCheck();
        }
        if (state.phase === 'error') {
          clearInterval(checkInterval);
          this.isExportingSerenity = false;
          this.serenityReportPhase = '';
          this.serenityProgressPct = 0;
          this.toastService.error(state.error || 'Error al generar reporte Serenity');
          this.cdr.markForCheck();
        }
      }, 1000);

      setTimeout(() => {
        clearInterval(checkInterval);
        if (this.isExportingSerenity) {
          this.isExportingSerenity = false;
          this.serenityReportPhase = '';
          this.serenityReportService.stopPolling();
          this.toastService.warning('Timeout: el reporte esta tardando demasiado');
          this.cdr.markForCheck();
        }
      }, 600000);
    } catch (err) {
      this.isExportingSerenity = false;
      this.serenityReportPhase = '';
      this.toastService.error(errorMessage(err) || 'Error al iniciar reporte Serenity');
      this.cdr.markForCheck();
    }
  }

  formatSerenityDate(iso: string): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return (
      d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    );
  }

  /**
   * Tiempo relativo legible ("hace 5 min") para dar contexto rápido del reporte.
   * Solo presentación: no altera datos ni comportamiento.
   */
  formatSerenityRelative(iso: string): string {
    if (!iso) return '';
    const ts = new Date(iso).getTime();
    if (Number.isNaN(ts)) return '';

    const diffSec = Math.floor((Date.now() - ts) / 1000);
    if (diffSec < 0) return '';
    if (diffSec < 60) return 'hace unos segundos';

    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `hace ${mins} min`;

    const hours = Math.floor(mins / 60);
    if (hours < 24) return `hace ${hours} h`;

    const days = Math.floor(hours / 24);
    if (days === 1) return 'ayer';
    if (days < 30) return `hace ${days} días`;
    return '';
  }

  /** Texto accesible del estado del reporte. */
  serenityStatusLabel(status: string): string {
    if (status === 'pending') return 'Generando...';
    if (status === 'completed') return 'Completado';
    if (status === 'error') return 'Error';
    return status;
  }

  async openSerenityHistoryModal(): Promise<void> {
    this.showSerenityHistory = true;
    this.isLoadingSerenityHistory = true;
    try {
      await this.loadHistory();
    } finally {
      this.isLoadingSerenityHistory = false;
    }
    this.startSerenityHistoryPolling();
  }

  /** Refresco manual del estado del reporte (además del polling automático). */
  async refreshSerenityHistory(): Promise<void> {
    if (this.isLoadingSerenityHistory) return;
    this.isLoadingSerenityHistory = true;
    try {
      await this.loadHistory();
    } finally {
      this.isLoadingSerenityHistory = false;
    }
    this.startSerenityHistoryPolling();
  }

  closeSerenityHistory(): void {
    this.showSerenityHistory = false;
    this.stopSerenityHistoryPolling();
  }

  /** Descarga el reporte Serenity (.zip) más reciente generado. */
  async downloadLatestSerenityZip(): Promise<void> {
    await this.loadHistory();
    const latest = this.serenityHistory.find((r) => r.artifactDownloadUrl);
    if (!latest) {
      this.toastService.warning('Aún no hay un reporte Serenity generado');
      await this.openSerenityHistoryModal();
      return;
    }
    let href: string;
    try {
      href = await this.serenityReportService.getFreshDownloadUrl(latest);
    } catch (err) {
      this.toastService.error(errorMessage(err) || 'No se pudo descargar el reporte Serenity');
      return;
    }
    const a = document.createElement('a');
    a.href = href;
    a.download = 'serenity-report.zip';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    this.toastService.success('Descargando reporte Serenity');
  }

  private serenityHistoryPollTimer: any = null;

  private startSerenityHistoryPolling(): void {
    this.stopSerenityHistoryPolling();
    this.serenityHistoryPollTimer = setInterval(async () => {
      const pending = this.serenityHistory.filter((r) => r.status === 'pending' && !r.artifactDownloadUrl);
      if (pending.length === 0) {
        this.stopSerenityHistoryPolling();
        return;
      }
      for (const r of pending) {
        await this.checkReportStatus(r.id);
      }
    }, 5000);
  }

  protected stopSerenityHistoryPolling(): void {
    if (this.serenityHistoryPollTimer) {
      clearInterval(this.serenityHistoryPollTimer);
      this.serenityHistoryPollTimer = null;
    }
  }

  async loadHistory(): Promise<void> {
    this.serenityHistory = await this.serenityReportService.loadHistory(this.execution?.id);
  }

  async checkReportStatus(id: string): Promise<void> {
    const updated = await this.serenityReportService.checkReportStatus(id);
    if (updated) {
      const idx = this.serenityHistory.findIndex((r) => r.id === id);
      if (idx >= 0) this.serenityHistory[idx] = updated;
      else this.serenityHistory.unshift(updated);
    }
    this.cdr.detectChanges();
  }

  async removeFromHistory(id: string): Promise<void> {
    await this.serenityReportService.removeFromHistory(id, this.execution?.id);
    this.serenityHistory = this.serenityHistory.filter((r) => r.id !== id);
  }

  startAttachToPlan(reportId: string): void {
    if (this.attachingReportId === reportId) {
      this.cancelAttachToPlan();
      return;
    }
    this.attachingReportId = reportId;
    this.attachPlanIdInput = this.lastValidatedPlanId || '';
    const report = this.serenityHistory.find((r) => r.id === reportId);
    this.attachFileNameInput = this.buildDefaultAttachFileName(report);
    this.isAttaching = false;
  }

  private buildDefaultAttachFileName(report: SerenityReportRecord | undefined): string {
    const baseName = (report?.name || 'Reporte_Serenity')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^\w-]+/g, '_')
      .slice(0, 60);
    return `${baseName}.zip`;
  }

  onEvidencePlanValidated(event: { planId: string; planTitle: string }): void {
    this.lastValidatedPlanId = event.planId;
    this.lastValidatedPlanTitle = event.planTitle;
  }

  cancelAttachToPlan(): void {
    this.attachingReportId = null;
    this.attachPlanIdInput = '';
    this.attachFileNameInput = '';
    this.isAttaching = false;
  }

  getAttachingReport(): SerenityReportRecord | undefined {
    return this.serenityHistory.find((r) => r.id === this.attachingReportId);
  }

  /** Abre en Azure DevOps el plan al que se publicó la evidencia desde el historial. */
  openAttachedPlanInDevOps(): void {
    if (this.lastAttachedPlanUrl) {
      window.open(this.lastAttachedPlanUrl, '_blank', 'noopener');
    }
  }

  async confirmAttachToPlan(report: SerenityReportRecord | undefined): Promise<void> {
    if (!report) return;
    const planId = this.attachPlanIdInput.trim();
    if (!planId || !report.artifactDownloadUrl) return;

    this.isAttaching = true;

    try {
      const validated = await this.azureEvidenceService.validateTestPlan(planId);
      this.toastService.success(`Plan ${validated.planId} validado`);

      const zipBlob = await this.serenityReportService.downloadReport(report);
      const base64 = await this.blobToBase64(zipBlob);

      const fileName = (this.attachFileNameInput || this.buildDefaultAttachFileName(report)).trim();

      await this.azureEvidenceService.uploadAttachment(
        planId,
        validated.areaPath,
        fileName,
        base64,
        validated.planTitle,
        validated.projectId,
      );

      this.toastService.success('Evidencia publicada en el plan de pruebas');
      this.lastValidatedPlanId = planId;
      this.lastValidatedPlanTitle = validated.planTitle;
      this.lastAttachedPlanUrl = validated.sourceUrl || '';
      this.lastAttachedReportId = report.id;
      this.cancelAttachToPlan();
    } catch (err) {
      this.toastService.error('Error al vincular: ' + (errorMessage(err) || 'Error desconocido'));
    } finally {
      this.isAttaching = false;
    }
  }

  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        resolve(result.includes(',') ? result.split(',')[1] : result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
}
