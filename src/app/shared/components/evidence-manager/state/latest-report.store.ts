import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { SerenityReportRecord, SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { logWarning } from '@shared/utils/log-error';

const POLL_MS = 5000;

/** Último reporte Serenity de la ejecución; mientras se genera, se consulta su estado. */
@Injectable()
export class LatestReportStore {
  private readonly service = inject(SerenityReportService);

  readonly report = signal<SerenityReportRecord | null>(null);
  readonly isLoading = signal(false);
  readonly isReady = computed(() => !!this.report()?.artifactDownloadUrl);
  readonly isPending = computed(() => this.report()?.status === 'pending');
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPolling());
  }

  async load(executionId: string | undefined): Promise<void> {
    this.stopPolling();
    this.isLoading.set(true);
    try {
      this.report.set((await this.service.loadHistory(executionId))[0] ?? null);
      if (this.isPending()) this.startPolling();
    } catch (error) {
      logWarning('No se pudo consultar el último reporte Serenity', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  stopPolling(): void {
    clearInterval(this.timer);
  }

  private startPolling(): void {
    this.stopPolling();
    this.timer = setInterval(async () => {
      const updated = await this.service.checkReportStatus(this.report()!.id);
      if (updated) this.report.set(updated);
      if (!this.isPending()) this.stopPolling();
    }, POLL_MS);
  }
}
