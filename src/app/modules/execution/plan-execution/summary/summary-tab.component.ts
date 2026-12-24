import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { formatDateTime } from '@shared/utils/date-time';
import { CaseListStore } from '../state/case-list.store';
import { ExecutionStore } from '../state/execution.store';
import { CaseStatus, STATUS_LABEL } from '../state/execution.utils';

/** Pestaña de resumen: avance y métricas de la ejecución. */
@Component({
  selector: 'app-summary-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './summary-tab.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './summary-tab.component.scss'],
})
export class SummaryTabComponent {
  private readonly exec = inject(ExecutionStore);
  protected readonly list = inject(CaseListStore);

  protected readonly createdAt = computed(() => formatDateTime(this.exec.execution()?.createdAt));
  protected readonly completion = computed(() => Math.round(this.exec.stats().completion));

  /** Estado general: basta un escenario fallido para que la ejecución quede fallida. */
  protected readonly status = computed((): CaseStatus => {
    const total = this.list.rows().length;
    const { failed, completed, 'in-progress': inProgress } = this.list.counts();
    if (failed) return 'failed';
    if (total && completed === total) return 'completed';
    return inProgress || completed ? 'in-progress' : 'pending';
  });
  protected readonly statusLabel = computed(() =>
    this.status() === 'failed' ? 'Fallido' : STATUS_LABEL[this.status()],
  );

  /** Porcentaje de escenarios en ese estado. */
  protected percent(status: CaseStatus): number {
    const total = this.list.rows().length;
    return total ? Math.round((this.list.counts()[status] / total) * 100) : 0;
  }
}
