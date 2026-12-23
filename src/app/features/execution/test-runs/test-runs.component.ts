import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { ChangeDetectionStrategy, Component, OnInit, OnDestroy, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { HUData, TestRun, TestRunStatus } from '@shared/models/hu-data.model';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { Subscription } from 'rxjs';
import { TestRunCreateState } from './state/test-run-create.state';

import { LoaderComponent } from '@ui/widgets/loader/loader.component';
import { EmptyStateComponent } from '@ui/widgets/empty-state/empty-state.component';
import { PaginatorComponent } from '@ui/widgets/paginator/paginator.component';
import { ModalComponent } from '@ui/widgets/modal/modal.component';
@Component({
  selector: 'app-test-runs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [BackdropDirective, CommonModule, FormsModule, ConfirmationModalComponent, LoaderComponent, EmptyStateComponent, PaginatorComponent, ModalComponent],
  templateUrl: './test-runs.component.html',
  styleUrls: [
    './styles/header-table.scss',
    './styles/bulk-pagination-states.scss',
    './styles/create-modal.scss',
    './styles/case-selector.scss',
    './styles/responsive.scss',
  ],
  host: {
    'document:click': 'onDocumentClick()',
  },
})
export class TestRunsComponent extends TestRunCreateState implements OnInit, OnDestroy {
  private router = inject(Router);

  // Delete modal
  showDeleteModal = false;
  runsToDelete: TestRun[] = [];
  deleteModalMessage = '';

  readonly statusOptions: TestRunStatus[] = ['Pending', 'In Progress', 'Completed', 'Failed', 'Blocked'];
  private readonly CONTEXT_KEY = 'test_runs_context';

  private huSyncSubscription: Subscription | null = null;

  Math = Math;

  ngOnInit(): void {
    // Only trust router state from an active navigation (not stale history.state)
    const nav = this.router.getCurrentNavigation();
    const navState = nav?.extras?.state;

    if (navState?.['hu']) {
      this.hu = navState['hu'] as HUData;
      this.testPlanId = navState['testPlanId'] || '';
      this.testPlanTitle = navState['testPlanTitle'] || '';
      this.saveContext();
      this.loadTestRuns();
    } else {
      // Always restore from sessionStorage when there's no active navigation
      const restored = this.restoreContext();
      if (restored) {
        this.loadTestRuns();
      } else {
        this.toastService.warning('No se encontró la HU seleccionada');
        this.isLoading = false;
      }
    }
  }

  private saveContext(): void {
    try {
      sessionStorage.setItem(
        this.CONTEXT_KEY,
        JSON.stringify({
          hu: this.hu,
          testPlanId: this.testPlanId,
          testPlanTitle: this.testPlanTitle,
        }),
      );
    } catch {
      // Se ignora: el fallo no es crítico para el flujo.
    }
  }

  private restoreContext(): boolean {
    try {
      const raw = sessionStorage.getItem(this.CONTEXT_KEY);
      if (!raw) return false;
      const ctx = JSON.parse(raw);
      if (ctx?.hu) {
        this.hu = ctx.hu as HUData;
        this.testPlanId = ctx.testPlanId || '';
        this.testPlanTitle = ctx.testPlanTitle || '';
        return true;
      }
    } catch {
      // Se ignora: el fallo no es crítico para el flujo.
    }
    return false;
  }

  ngOnDestroy(): void {
    this.huSyncSubscription?.unsubscribe();
  }

  onDocumentClick(): void {}

  // ── Actions ──

  executeRun(run: TestRun): void {
    if (!this.hu) return;

    // Filter HU test cases if specific ones were selected
    let huForExecution = this.hu;
    if (!run.includeAllTestCases && run.selectedTestCaseIds.length > 0 && this.hu.detailedTestCases) {
      const selectedIds = new Set(run.selectedTestCaseIds);
      const filteredCases = this.hu.detailedTestCases.filter((tc) => {
        const id = tc.dbId || tc.title;
        return selectedIds.has(id);
      });
      huForExecution = { ...this.hu, detailedTestCases: filteredCases };
    }

    this.router.navigate(['/viewer/execute-plan'], {
      state: {
        hu: huForExecution,
        testPlanId: this.testPlanId,
        testPlanTitle: this.testPlanTitle,
        testRunId: run.id,
        testRunName: run.name,
        forceNewExecution: !run.executionId,
      },
    });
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
        // If it's a legacy execution (from plan_executions), delete from there
        if (run.executionId) {
          try {
            await this.storageService.deleteExecution(run.executionId);
          } catch {
            // Se ignora: el fallo no es crítico para el flujo.
          }
        }
        // Delete from test_runs table (may not exist for legacy runs)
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

  // ── Helpers ──

  getProgressPercent(run: TestRun): number {
    if (!run.totalTestCases) return 0;
    return Math.round((run.completedTestCases / run.totalTestCases) * 100);
  }

  getStatusClass(status: TestRunStatus): string {
    const map: Record<TestRunStatus, string> = {
      Pending: 'status-pending',
      'In Progress': 'status-in-progress',
      Completed: 'status-completed',
      Failed: 'status-failed',
      Blocked: 'status-blocked',
    };
    return map[status] || 'status-pending';
  }

  getStatusLabel(status: TestRunStatus): string {
    const map: Record<TestRunStatus, string> = {
      Pending: 'Pendiente',
      'In Progress': 'En Progreso',
      Completed: 'Completado',
      Failed: 'Fallido',
      Blocked: 'Bloqueado',
    };
    return map[status] || status;
  }

  formatDate(timestamp: number): string {
    const d = new Date(timestamp);
    return d.toLocaleDateString('es-CO', { month: 'numeric', day: 'numeric', year: 'numeric' });
  }

  formatTimeAgo(timestamp: number): string {
    const diff = Date.now() - timestamp;
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} minute${minutes !== 1 ? 's' : ''} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `about ${hours} hour${hours !== 1 ? 's' : ''} ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days !== 1 ? 's' : ''} ago`;
  }

  // ── Navigation ──

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.testPlanId) {
      this.router.navigate(['/viewer'], { queryParams: { id: this.testPlanId } });
    } else {
      this.router.navigate(['/viewer']);
    }
  }

  goToHuScenarios(): void {
    if (!this.hu) return;
    this.router.navigate(['/viewer/hu-scenarios'], {
      queryParams: {
        huId: this.hu.dbUuid || this.hu.id,
        testPlanId: this.testPlanId,
      },
      state: {
        hu: this.hu,
        testPlanId: this.testPlanId,
        testPlanTitle: this.testPlanTitle,
      },
    });
  }
}
