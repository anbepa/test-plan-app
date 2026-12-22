import { ChangeDetectorRef, inject } from '@angular/core';
import { PlanExecution, TestRun, TestRunStatus } from '@shared/models/hu-data.model';
import { ExecutionStorageService } from '@core/database/execution-storage.service';
import { SessionService } from '@core/auth/session.service';
import { TestRunPort, TestRunProgress, testRunProgressOf } from '@core/data/ports/test-run.port';
import { LOAD_ERROR } from './manual-execution.types';

/** Lista de ejecuciones: carga, filtros, paginación y formatos. */
export abstract class RunsListState {
  protected storageService = inject(ExecutionStorageService);
  private readonly session = inject(SessionService);
  protected readonly testRunRepo = inject(TestRunPort);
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

      // 1. Load from test_runs table
      let newRuns: TestRun[] = [];
      try {
        const rows = await this.testRunRepo.listByUser(userId);
        newRuns = rows.map((row: any) => this.rowToTestRun(row));
      } catch (error) {
        console.error('Error loading test runs:', error);
        this.loadError = LOAD_ERROR;
      }

      // 2. Load legacy executions from plan_executions
      let legacyRuns: TestRun[] = [];
      let allExecutions: PlanExecution[] = [];
      try {
        allExecutions = await this.storageService.getAllExecutions();
        const newRunExecutionIds = new Set(newRuns.map((r) => r.executionId).filter(Boolean));

        legacyRuns = allExecutions
          .filter((exec) => !newRunExecutionIds.has(exec.id))
          .map((exec) => this.executionToTestRun(exec));
      } catch (error) {
        console.error('Error loading test runs:', error);
        this.loadError = LOAD_ERROR;
      }

      // 3. Sync status of test_runs that have an associated execution
      if (allExecutions.length > 0) {
        const execMap = new Map(allExecutions.map((e) => [e.id, e]));
        for (const run of newRuns) {
          if (run.executionId && execMap.has(run.executionId)) {
            Object.assign(run, this.withExecutionProgress(run, execMap.get(run.executionId)));
          }
        }
      }

      this.testRuns = [...newRuns, ...legacyRuns];
      this.applyFilters();
    } catch (err) {
      console.error('Error loading test runs:', err);
      this.loadError = LOAD_ERROR;
      this.testRuns = [];
      this.applyFilters();
    } finally {
      this.isLoading = false;
      this.cdr.detectChanges();
    }
  }

  private progressOf(exec: PlanExecution): TestRunProgress {
    return testRunProgressOf((exec.testCases || []).map((tc) => tc.status));
  }

  /** Una corrida ya vinculada toma el estado y el avance de su ejecución. */
  private withExecutionProgress(run: TestRun, exec: PlanExecution | undefined): TestRun {
    if (!exec) return run;
    const { status, completed, total } = this.progressOf(exec);
    return { ...run, status, completedTestCases: completed, totalTestCases: total || run.totalTestCases };
  }

  private executionToTestRun(exec: PlanExecution): TestRun {
    const progress = this.progressOf(exec);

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

  private rowToTestRun(row: any): TestRun {
    return {
      id: row.id,
      name: row.name || '',
      huId: row.hu_id || '',
      huTitle: row.hu_title || '',
      testPlanId: row.test_plan_id || '',
      testPlanTitle: row.test_plan_title || '',
      status: row.status || 'Pending',
      notes: row.notes || '',
      tags: row.tags || [],
      milestone: row.milestone || '',
      selectedTestCaseIds: row.selected_test_case_ids || [],
      includeAllTestCases: row.include_all_test_cases ?? true,
      totalTestCases: row.total_test_cases || 0,
      completedTestCases: row.completed_test_cases || 0,
      executionId: row.execution_id || undefined,
      createdAt: new Date(row.created_at).getTime(),
      updatedAt: new Date(row.updated_at).getTime(),
    };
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
