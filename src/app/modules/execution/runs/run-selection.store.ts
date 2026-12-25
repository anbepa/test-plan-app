import { Injectable, computed, inject, signal } from '@angular/core';
import { SessionService } from '@core/auth/session.service';
import { ToastService } from '@core/services/toast.service';
import { TestRun } from '@domain/models/hu-data.model';
import { TestRunGateway } from '@domain/models/test-run/gateway/test-run.gateway';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { logError } from '@shared/utils/log-error';
import { RunsStore } from './runs.store';

const plural = (count: number): string => (count !== 1 ? 'ejecuciones' : 'ejecución');

/** Corridas marcadas en la tabla y su eliminación, con confirmación. */
@Injectable()
export class RunSelectionStore {
  private readonly runs = inject(RunsStore);
  private readonly executions = inject(ExecutionStorageService);
  private readonly session = inject(SessionService);
  private readonly testRuns = inject(TestRunGateway);
  private readonly toast = inject(ToastService);

  readonly selectedIds = signal<string[]>([]);
  readonly allVisibleSelected = computed(() => {
    const visible = this.runs.visibleRuns();
    return visible.length > 0 && visible.every((run) => this.isSelected(run));
  });

  private readonly runsToDelete = signal<TestRun[]>([]);
  readonly showDeleteModal = signal(false);
  readonly deleteMessage = signal('');

  isSelected(run: TestRun): boolean {
    return this.selectedIds().includes(run.id);
  }

  select(runs: TestRun[], checked: boolean): void {
    const ids = new Set(runs.map((run) => run.id));
    this.selectedIds.update((selected) => [...selected.filter((id) => !ids.has(id)), ...(checked ? ids : [])]);
  }

  selectVisible(checked: boolean): void {
    this.select(this.runs.visibleRuns(), checked);
  }

  clear(): void {
    this.selectedIds.set([]);
  }

  askToDelete(run: TestRun): void {
    this.openDeleteModal([run], `la ejecución "${run.name}"`);
  }

  askToDeleteSelected(): void {
    const selected = this.runs.runs().filter((run) => this.isSelected(run));
    this.openDeleteModal(selected, `${selected.length} ${plural(selected.length)}`);
  }

  private openDeleteModal(runs: TestRun[], what: string): void {
    this.runsToDelete.set(runs);
    this.deleteMessage.set(`¿Estás seguro de que deseas eliminar ${what}? Esta acción no se puede deshacer.`);
    this.showDeleteModal.set(true);
  }

  cancelDelete(): void {
    this.showDeleteModal.set(false);
    this.runsToDelete.set([]);
  }

  async confirmDelete(): Promise<void> {
    const runs = this.runsToDelete();
    if (!runs.length) return;
    try {
      const userId = await this.session.requireUserId('No authenticated user');
      for (const run of runs) {
        // Una corrida puede no tener ejecución (nunca se abrió) o no tener corrida (ejecución antigua).
        if (run.executionId) await this.executions.deleteExecution(run.executionId).catch(() => undefined);
        await this.testRuns.delete(run.id, userId).catch(() => undefined);
      }
      this.toast.success(`${runs.length} ${plural(runs.length)} eliminada${runs.length !== 1 ? 's' : ''}`);
      this.cancelDelete();
      this.clear();
      await this.runs.load();
    } catch (error) {
      logError('Error al eliminar las ejecuciones', error);
      this.toast.error('Error al eliminar las ejecuciones');
    }
  }
}
