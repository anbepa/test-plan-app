import { TestRun, TestRunStatus } from '@shared/models/hu-data.model';
import { CreateRunState } from './create-run.state';

/** Selección y eliminación de ejecuciones. */
export abstract class RunSelectionState extends CreateRunState {
  // Selection
  selectedRunIds: string[] = [];
  // Delete modal
  showDeleteModal = false;
  runToDelete: TestRun | null = null;
  runsToDelete: TestRun[] = [];
  deleteModalMessage = '';
  readonly statusOptions: TestRunStatus[] = ['Pending', 'In Progress', 'Completed', 'Failed', 'Blocked'];
  readonly predefinedTags: string[] = [
    'Regresión',
    'Smoke',
    'Funcional',
    'Integración',
    'UAT',
    'E2E',
    'Sprint',
    'Hotfix',
    'Exploratoria',
  ];
  Math = Math;

  // ── Selection ──

  isRunSelected(run: TestRun): boolean {
    return this.selectedRunIds.includes(run.id);
  }

  areAllVisibleSelected(): boolean {
    return this.paginatedRuns.length > 0 && this.paginatedRuns.every((r) => this.selectedRunIds.includes(r.id));
  }

  onToggleSelectAll(checked: boolean): void {
    if (checked) {
      const visibleIds = this.paginatedRuns.map((r) => r.id);
      this.selectedRunIds = [...new Set([...this.selectedRunIds, ...visibleIds])];
    } else {
      const visibleIds = new Set(this.paginatedRuns.map((r) => r.id));
      this.selectedRunIds = this.selectedRunIds.filter((id) => !visibleIds.has(id));
    }
  }

  onRunSelectionChange(run: TestRun, checked: boolean): void {
    if (checked) {
      if (!this.selectedRunIds.includes(run.id)) this.selectedRunIds.push(run.id);
    } else {
      this.selectedRunIds = this.selectedRunIds.filter((id) => id !== run.id);
    }
  }

  clearSelection(): void {
    this.selectedRunIds = [];
  }

  confirmDeleteRun(run: TestRun): void {
    this.runsToDelete = [run];
    this.deleteModalMessage = `¿Estás seguro de que deseas eliminar la ejecución "${run.name}"? Esta acción no se puede deshacer.`;
    this.showDeleteModal = true;
  }

  deleteSelectedRuns(): void {
    this.runsToDelete = this.testRuns.filter((r) => this.selectedRunIds.includes(r.id));
    const count = this.runsToDelete.length;
    this.deleteModalMessage = `¿Estás seguro de que deseas eliminar ${count} ${count !== 1 ? 'ejecuciones' : 'ejecución'}? Esta acción no se puede deshacer.`;
    this.showDeleteModal = true;
  }

  cancelDelete(): void {
    this.showDeleteModal = false;
    this.runsToDelete = [];
    this.deleteModalMessage = '';
  }

  async deleteRun(): Promise<void> {
    if (this.runsToDelete.length === 0) return;

    try {
      const userId = await this.getCurrentUserId();

      for (const run of this.runsToDelete) {
        if (run.executionId) {
          try {
            await this.storageService.deleteExecution(run.executionId);
          } catch {
            // Se ignora: el fallo no es crítico para el flujo.
          }
        }
        try {
          await this.testRunRepo.delete(run.id, userId);
        } catch {
          // Se ignora: el fallo no es crítico para el flujo.
        }
      }

      const count = this.runsToDelete.length;
      this.toastService.success(
        `${count} ${count !== 1 ? 'ejecuciones' : 'ejecución'} eliminada${count !== 1 ? 's' : ''}`,
      );
      this.showDeleteModal = false;
      this.runsToDelete = [];
      this.selectedRunIds = [];
      await this.loadTestRuns();
    } catch (err) {
      console.error('Error deleting test runs:', err);
      this.toastService.error('Error al eliminar las ejecuciones');
    }
  }
}
