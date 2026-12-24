import { Injectable, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { SerenityReportRecord, SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { describeError } from '@shared/utils/error-message';
import { readBase64 } from '@shared/utils/files';
import { SerenityHistoryStore } from './serenity-history.store';

/** Publica un reporte Serenity del historial en un plan de pruebas de Azure DevOps. */
@Injectable()
export class ReportAttachStore {
  private readonly history = inject(SerenityHistoryStore);
  private readonly reports = inject(SerenityReportService);
  private readonly azure = inject(AzureDevOpsEvidenceService);
  private readonly toast = inject(ToastService);

  /** Reporte cuyo formulario está abierto. */
  readonly reportId = signal<string | null>(null);
  readonly planId = signal('');
  readonly fileName = signal('');
  readonly isAttaching = signal(false);
  /** Último plan validado en la pantalla: no se vuelve a pedir. */
  readonly validatedPlanId = signal('');
  /** Último reporte publicado y el plan donde quedó (para "Abrir en DevOps"). */
  readonly published = signal<{ reportId: string; planUrl: string } | null>(null);

  start(reportId: string): void {
    if (this.reportId() === reportId) {
      this.cancel();
      return;
    }
    this.reportId.set(reportId);
    this.planId.set(this.validatedPlanId());
    this.fileName.set(defaultFileName(this.history.reports().find((report) => report.id === reportId)));
  }

  cancel(): void {
    this.reportId.set(null);
    this.planId.set('');
    this.fileName.set('');
  }

  async confirm(report: SerenityReportRecord): Promise<void> {
    const planId = this.planId().trim();
    if (!planId || !report.artifactDownloadUrl) return;
    this.isAttaching.set(true);
    try {
      const plan = await this.azure.validateTestPlan(planId);
      this.toast.success(`Plan ${plan.planId} validado`);
      const content = await readBase64(await this.reports.downloadReport(report));
      const fileName = (this.fileName() || defaultFileName(report)).trim();
      await this.azure.uploadAttachment(planId, plan.areaPath, fileName, content, plan.planTitle, plan.projectId);
      this.toast.success('Evidencia publicada en el plan de pruebas');
      this.validatedPlanId.set(planId);
      this.published.set({ reportId: report.id, planUrl: plan.sourceUrl || '' });
      this.cancel();
    } catch (error) {
      this.toast.error('Error al vincular: ' + describeError(error, 'Error desconocido'));
    } finally {
      this.isAttaching.set(false);
    }
  }

  openPublishedPlan(): void {
    const url = this.published()?.planUrl;
    if (url) window.open(url, '_blank', 'noopener');
  }
}

function defaultFileName(report: SerenityReportRecord | undefined): string {
  const name = (report?.name || 'Reporte_Serenity')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^\w-]+/g, '_')
    .slice(0, 60);
  return `${name}.zip`;
}
