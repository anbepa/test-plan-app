import { ChangeDetectorRef, inject } from '@angular/core';
import { HUData, TestRun, TestRunStatus } from '@domain/models/hu-data.model';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { SessionService } from '@core/auth/session.service';
import type { ExecutionSummary } from '@domain/models/execution-records/gateway/execution-records.gateway';
import {
  TestRunGateway,
  TestRunRecord,
  testRunFromRecord,
  testRunProgressOf,
  withExecutionProgress,
} from '@domain/models/test-run/gateway/test-run.gateway';
import { logError } from '@shared/utils/log-error';

const LOAD_ERROR = 'No se pudieron cargar todas las ejecuciones. Revisa tu conexión e intenta de nuevo.';

/** Lista de ejecuciones de la HU: carga, búsqueda, filtros, paginación y selección. */
export abstract class TestRunListState {
  protected storageService = inject(ExecutionStorageService);
  private readonly session = inject(SessionService);
  protected readonly testRunRepo = inject(TestRunGateway);
  protected cdr = inject(ChangeDetectorRef);

  hu: HUData | null = null;
  testPlanId = '';
  testPlanTitle = '';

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

  // Selection
  selectedRunIds: string[] = [];

  // ── Data Loading ──

  async loadTestRuns(): Promise<void> {
    if (!this.hu) return;
    this.isLoading = true;
    this.loadError = '';
    this.cdr.detectChanges();

    try {
      const userId = await this.getCurrentUserId();
      const [runs, executions] = await Promise.all([
        this.orLoadError(this.testRunRepo.listByUser(userId, this.hu.id)),
        this.orLoadError(this.storageService.getExecutionSummaries(this.hu.id)),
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
      name: exec.huTitle || 'Execution',
      huId: exec.huId || '',
      huTitle: exec.huTitle || '',
      testPlanId: this.testPlanId,
      testPlanTitle: this.testPlanTitle,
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
          r.id.toLowerCase().includes(q) ||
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
}
