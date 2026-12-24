import { ChangeDetectorRef, inject } from '@angular/core';
import { TestRun, TestRunStatus } from '@domain/models/hu-data.model';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { SessionService } from '@core/auth/session.service';
import type { ExecutionSummary } from '@domain/models/execution-records/gateway/execution-records.gateway';
import {
  TestRunGateway,
  testRunFromRecord,
  TestRunRecord,
  testRunProgressOf,
  withExecutionProgress,
} from '@domain/models/test-run/gateway/test-run.gateway';
import { LOAD_ERROR } from './manual-execution.types';
import { logError } from '@shared/utils/log-error';

/** Lista de ejecuciones: carga, filtros, paginación y formatos. */
export abstract class RunsListState {
  protected storageService = inject(ExecutionStorageService);
  private readonly session = inject(SessionService);
  protected readonly testRunRepo = inject(TestRunGateway);
  protected cdr = inject(ChangeDetectorRef);
  // Test runs data
  testRuns: TestRun[] = [];
  filteredRuns: TestRun[] = [];
  paginatedRuns: TestRun[] = [];
  isLoading = true;

  /** Aviso cuando la base de datos falla: la lista puede estar vacía o incompleta. */
  loadError = '';
  // Search & filters
  searchQuery = '';
  statusFilter: TestRunStatus | 'all' = 'all';
  sortOrder: 'newest' | 'oldest' = 'newest';
  // Pagination
  currentPage = 1;
  itemsPerPage = 6;
  totalPages = 1;

  // ── Data Loading ──

  async loadTestRuns(): Promise<void> {
    this.isLoading = true;
    this.loadError = '';
    this.testRuns = [];
    this.filteredRuns = [];
    this.paginatedRuns = [];
    this.cdr.detectChanges();

    try {
      const userId = await this.getCurrentUserId();
      const [runs, executions] = await Promise.all([
        this.orLoadError(this.testRunRepo.listByUser(userId)),
        this.orLoadError(this.storageService.getExecutionSummaries()),
      ]);

      const byId = new Map(executions.map((exec) => [exec.id, exec]));
      const newRuns = runs
        .map((row) => this.rowToTestRun(row))
        .map((run) => withExecutionProgress(run, byId.get(run.executionId || '')?.statuses));

      // Ejecuciones antiguas, sin corrida asociada
      const linkedIds = new Set(newRuns.map((run) => run.executionId).filter(Boolean));
      const legacyRuns = executions
        .filter((exec) => !linkedIds.has(exec.id))
        .map((exec) => this.executionToTestRun(exec));

      this.testRuns = [...newRuns, ...legacyRuns];
      this.applyFilters();
    } catch (err) {
      logError('Error loading test runs', err);
      this.loadError = LOAD_ERROR;
      this.testRuns = [];
      this.applyFilters();
    } finally {
      this.isLoading = false;
      this.cdr.detectChanges();
    }
  }

  /** Si una de las dos consultas falla se avisa, pero se muestra lo que devolvió la otra. */
  private async orLoadError<T>(rows: Promise<T[]>): Promise<T[]> {
    try {
      return await rows;
    } catch (error) {
      logError('Error loading test runs', error);
      this.loadError = LOAD_ERROR;
      return [];
    }
  }

  private executionToTestRun(exec: ExecutionSummary): TestRun {
    const progress = testRunProgressOf(exec.statuses);

    return {
      id: exec.id,
      name: exec.huTitle || 'Ejecución',
      huId: exec.huId || '',
      huTitle: exec.huTitle || '',
      testPlanId: '',
      testPlanTitle: '',
      status: progress.status,
      notes: '',
      tags: [],
      milestone: '',
      selectedTestCaseIds: [],
      includeAllTestCases: true,
      totalTestCases: progress.total,
      completedTestCases: progress.completed,
      executionId: exec.id,
      createdAt: exec.createdAt || Date.now(),
      updatedAt: exec.updatedAt || Date.now(),
    };
  }

  private rowToTestRun(row: TestRunRecord): TestRun {
    return testRunFromRecord(row);
  }

  protected async getCurrentUserId(): Promise<string> {
    const fromSession = await this.session.sessionUserId();
    if (fromSession) return fromSession;
    // La sesión puede no estar lista en la primera navegación: espera un poco y reintenta.
    await new Promise((r) => setTimeout(r, 300));
    return this.session.requireUserId('No authenticated user');
  }

  // ── Filters & Pagination ──

  applyFilters(): void {
    let runs = [...this.testRuns];

    if (this.searchQuery.trim()) {
      const q = this.searchQuery.toLowerCase();
      runs = runs.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.huTitle.toLowerCase().includes(q) ||
          r.testPlanTitle.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q)),
      );
    }

    if (this.statusFilter !== 'all') {
      runs = runs.filter((r) => r.status === this.statusFilter);
    }

    runs.sort((a, b) => (this.sortOrder === 'newest' ? b.createdAt - a.createdAt : a.createdAt - b.createdAt));

    this.filteredRuns = runs;
    this.totalPages = Math.max(1, Math.ceil(runs.length / this.itemsPerPage));
    if (this.currentPage > this.totalPages) this.currentPage = 1;
    this.paginateRuns();
  }

  paginateRuns(): void {
    const start = (this.currentPage - 1) * this.itemsPerPage;
    this.paginatedRuns = this.filteredRuns.slice(start, start + this.itemsPerPage);
  }

  onSearchChange(): void {
    this.currentPage = 1;
    this.applyFilters();
  }

  onStatusFilterChange(): void {
    this.currentPage = 1;
    this.applyFilters();
  }

  onSortChange(): void {
    this.applyFilters();
  }

  // ── Pagination controls ──

  previousPage(): void {
    if (this.currentPage > 1) {
      this.currentPage--;
      this.paginateRuns();
    }
  }

  nextPage(): void {
    if (this.currentPage < this.totalPages) {
      this.currentPage++;
      this.paginateRuns();
    }
  }

  goToPage(page: number): void {
    this.currentPage = page;
    this.paginateRuns();
  }

  getPageNumbers(): number[] {
    const pages: number[] = [];
    const total = this.totalPages;
    const current = this.currentPage;
    if (total <= 7) {
      for (let i = 1; i <= total; i++) pages.push(i);
    } else {
      pages.push(1);
      if (current > 3) pages.push(-1);
      const start = Math.max(2, current - 1);
      const end = Math.min(total - 1, current + 1);
      for (let i = start; i <= end; i++) pages.push(i);
      if (current < total - 2) pages.push(-1);
      pages.push(total);
    }
    return pages;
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
    if (minutes < 1) return 'justo ahora';
    if (minutes < 60) return `hace ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `hace ${hours}h`;
    const days = Math.floor(hours / 24);
    return `hace ${days}d`;
  }
}
