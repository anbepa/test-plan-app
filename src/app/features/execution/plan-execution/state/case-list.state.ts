import { TestCaseExecution } from '@shared/models/hu-data.model';

import { ExecutionCoreState } from './execution-core.state';

/** Lista de escenarios: filtros, paginación, acordeón, menú de acciones y estados de los pasos. */
export abstract class CaseListState extends ExecutionCoreState {
  Math = Math;

  // ── Menú contextual (⋮) de acciones por caso de prueba ──────────────
  openActionsMenuId: string | null = null;
  actionsMenuPos: { top: number; left: number } = { top: 0, left: 0 };

  /** Abre/cierra el menú de acciones de una fila y lo posiciona bajo el botón. */
  toggleActionsMenu(testCaseId: string, event: MouseEvent): void {
    event.stopPropagation();

    if (this.openActionsMenuId === testCaseId) {
      this.openActionsMenuId = null;
      return;
    }

    const btn = event.currentTarget as HTMLElement;
    const rect = btn.getBoundingClientRect();
    const menuHeight = 230;
    const openUpwards = rect.bottom + menuHeight > window.innerHeight;

    this.actionsMenuPos = {
      top: openUpwards ? Math.max(8, rect.top - menuHeight - 6) : rect.bottom + 6,
      left: rect.right,
    };
    this.openActionsMenuId = testCaseId;
  }

  /** Cierra el menú de acciones. */
  closeActionsMenu(): void {
    this.openActionsMenuId = null;
  }
  statusFilter: string = 'all';
  searchQuery: string = '';
  expandedTestCaseIndex: number = -1;

  // Pagination
  currentPage: number = 1;
  pageSize: number = 10;

  get filteredTestCases(): TestCaseExecution[] {
    if (!this.execution) return [];
    return this.execution.testCases.filter((tc) => {
      const matchesStatus = this.statusFilter === 'all' || this.getTestCaseStatus(tc) === this.statusFilter;
      const matchesSearch = !this.searchQuery || tc.title.toLowerCase().includes(this.searchQuery.toLowerCase());
      return matchesStatus && matchesSearch;
    });
  }

  get totalPages(): number {
    return Math.ceil(this.filteredTestCases.length / this.pageSize);
  }

  get paginatedTestCases(): TestCaseExecution[] {
    const startIndex = (this.currentPage - 1) * this.pageSize;
    return this.filteredTestCases.slice(startIndex, startIndex + this.pageSize);
  }

  get visiblePages(): number[] {
    const total = this.totalPages;
    const current = this.currentPage;
    const pages: number[] = [];

    if (total <= 7) {
      for (let i = 1; i <= total; i++) pages.push(i);
    } else {
      if (current <= 4) {
        for (let i = 1; i <= 5; i++) pages.push(i);
        pages.push(-1); // ellipsis
        pages.push(total);
      } else if (current >= total - 3) {
        pages.push(1);
        pages.push(-1);
        for (let i = total - 4; i <= total; i++) pages.push(i);
      } else {
        pages.push(1);
        pages.push(-1);
        for (let i = current - 1; i <= current + 1; i++) pages.push(i);
        pages.push(-1);
        pages.push(total);
      }
    }
    return pages;
  }

  nextPage(): void {
    if (this.currentPage < this.totalPages) {
      this.goToPage(this.currentPage + 1);
    }
  }

  previousPage(): void {
    if (this.currentPage > 1) {
      this.goToPage(this.currentPage - 1);
    }
  }

  goToPage(page: number): void {
    if (page >= 1 && page <= this.totalPages) {
      this.currentPage = page;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  onFilterChange(): void {
    this.currentPage = 1;
  }

  trackByTestCaseId(index: number, testCase: TestCaseExecution): string {
    return testCase.testCaseId;
  }

  getTestCaseStatus(testCase: TestCaseExecution): 'pending' | 'in-progress' | 'completed' | 'failed' {
    if (!testCase?.steps?.length) return 'pending';
    const steps = testCase.steps;
    if (steps.every((s) => s.status === 'completed')) return 'completed';
    if (steps.some((s) => s.status === 'failed')) return 'failed';
    if (steps.some((s) => s.status === 'in-progress' || s.status === 'completed')) return 'in-progress';
    return 'pending';
  }

  // ── Accordion helpers ──
  toggleAccordion(index: number): void {
    this.expandedTestCaseIndex = this.expandedTestCaseIndex === index ? -1 : index;
  }

  getOriginalIndex(tc: TestCaseExecution): number {
    if (!this.execution) return -1;
    return this.execution.testCases.indexOf(tc);
  }

  selectStepInAccordion(tcIndex: number, stepIndex: number): void {
    this.activeTestCaseIndex = tcIndex;
    this.activeStepIndex = stepIndex;
    this.hydrateCurrentStep();
  }

  async updateStepStatusInAccordion(tcIndex: number, stepIndex: number, status: string): Promise<void> {
    if (!this.execution) return;
    const step = this.execution.testCases[tcIndex]?.steps[stepIndex];
    if (!step) return;
    step.status = status as any;
    this.execution.testCases[tcIndex].status = this.getTestCaseStatus(this.execution.testCases[tcIndex]);
    this.execution.updatedAt = Date.now();
    await this.fastSaveExecutionState();
    await this.updateStats(); // Recalcular stats para actualizar las barras de progreso
    this.cdr.detectChanges(); // Forzar re-render inmediato (markForCheck no garantiza esto tras await)
  }

  async setAllStepsStatus(tcIndex: number, status: 'pending' | 'in-progress' | 'completed' | 'failed'): Promise<void> {
    if (!this.execution) return;
    const tc = this.execution.testCases[tcIndex];
    if (!tc) return;
    tc.steps.forEach((s) => (s.status = status));
    tc.status = status;
    this.execution.updatedAt = Date.now();
    await this.fastSaveExecutionState();
    await this.updateStats(); // Recalcular stats para actualizar las barras de progreso
    this.cdr.detectChanges(); // Forzar re-render inmediato
    this.toastService.success('Estado actualizado');
  }

  // ── Summary / stat helpers ──
  getCountByStatus(status: string): number {
    if (!this.execution) return 0;
    return this.execution.testCases.filter((tc) => this.getTestCaseStatus(tc) === status).length;
  }

  getOverallCompletion(): number {
    return Math.round(this.stats?.completionPercentage || 0);
  }

  getStatusPercent(status: string): number {
    if (!this.execution || !this.execution.testCases.length) return 0;
    return Math.round((this.getCountByStatus(status) / this.execution.testCases.length) * 100);
  }

  getExecutionStatus(): string {
    if (!this.execution) return 'pending';
    const total = this.execution.testCases.length;
    if (!total) return 'pending';
    const failed = this.getCountByStatus('failed');
    const completed = this.getCountByStatus('completed');
    const inProgress = this.getCountByStatus('in-progress');
    if (failed > 0) return 'failed';
    if (completed === total) return 'completed';
    if (inProgress > 0 || completed > 0) return 'in-progress';
    return 'pending';
  }

  getExecutionStatusLabel(): string {
    const s = this.getExecutionStatus();
    switch (s) {
      case 'completed':
        return 'Completado';
      case 'failed':
        return 'Fallido';
      case 'in-progress':
        return 'En Progreso';
      default:
        return 'Pendiente';
    }
  }

  getSummaryStats(): { passRate: number; failRate: number; executed: number; inProgress: number; pending: number } {
    const total = this.execution?.testCases.length ?? 0;
    const passed = this.getCountByStatus('completed');
    const failed = this.getCountByStatus('failed');
    const inProgress = this.getCountByStatus('in-progress');
    const pending = this.getCountByStatus('pending');

    return {
      passRate: total ? Math.round((passed / total) * 100) : 0,
      failRate: total ? Math.round((failed / total) * 100) : 0,
      executed: passed + failed,
      inProgress,
      pending,
    };
  }

  formatDate(timestamp: number | string | undefined): string {
    if (!timestamp) return '—';
    const d = new Date(timestamp);
    return (
      d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    );
  }

  getStatusDisplayLabel(status: string): string {
    switch (status) {
      case 'completed':
        return 'Completado';
      case 'failed':
        return 'Falló';
      case 'in-progress':
        return 'En Progreso';
      default:
        return 'Pendiente';
    }
  }
}
