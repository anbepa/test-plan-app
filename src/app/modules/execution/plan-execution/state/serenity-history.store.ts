import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { SerenityReportRecord, SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { describeError } from '@shared/utils/error-message';
import { ExecutionStore } from './execution.store';

const POLL_MS = 5000;

/** Reportes Serenity de la ejecución: historial, estado de los pendientes y descarga. */
@Injectable()
export class SerenityHistoryStore {
  private readonly exec = inject(ExecutionStore);
  private readonly service = inject(SerenityReportService);
  private readonly toast = inject(ToastService);

  readonly isOpen = signal(false);
  readonly isLoading = signal(false);
  readonly reports = signal<SerenityReportRecord[]>([]);
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPolling());
  }

  async open(): Promise<void> {
    this.isOpen.set(true);
    await this.refresh();
  }

  close(): void {
    this.isOpen.set(false);
    this.stopPolling();
  }

  async refresh(): Promise<void> {
    if (this.isLoading()) return;
    this.isLoading.set(true);
    try {
      await this.load();
    } finally {
      this.isLoading.set(false);
    }
    this.startPolling();
  }

  async remove(id: string): Promise<void> {
    await this.service.removeFromHistory(id, this.exec.execution()?.id);
    this.reports.update((reports) => reports.filter((report) => report.id !== id));
  }

  /** Descarga el último reporte listo; si no hay ninguno, abre el historial. */
  async downloadLatest(): Promise<void> {
    await this.load();
    const latest = this.reports().find((report) => report.artifactDownloadUrl);
    if (!latest) {
      this.toast.warning('Aún no hay un reporte Serenity generado');
      await this.open();
      return;
    }
    try {
      downloadFrom(await this.service.getFreshDownloadUrl(latest));
      this.toast.success('Descargando reporte Serenity');
    } catch (error) {
      this.toast.error(describeError(error, 'No se pudo descargar el reporte Serenity'));
    }
  }

  private async load(): Promise<void> {
    this.reports.set(await this.service.loadHistory(this.exec.execution()?.id));
  }

  /** Revisa los reportes pendientes hasta que no quede ninguno. */
  private startPolling(): void {
    this.stopPolling();
    this.timer = setInterval(async () => {
      const pending = this.reports().filter((report) => report.status === 'pending' && !report.artifactDownloadUrl);
      if (!pending.length) this.stopPolling();
      for (const report of pending) await this.updateStatus(report.id);
    }, POLL_MS);
  }

  private stopPolling(): void {
    clearInterval(this.timer);
  }

  private async updateStatus(id: string): Promise<void> {
    const updated = await this.service.checkReportStatus(id);
    if (updated) this.reports.update((reports) => reports.map((report) => (report.id === id ? updated : report)));
  }
}

function downloadFrom(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = 'serenity-report.zip';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
