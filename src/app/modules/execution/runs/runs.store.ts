import { Injectable, computed, inject, signal } from '@angular/core';
import { SessionService } from '@core/auth/session.service';
import { TestRun, TestRunStatus } from '@domain/models/hu-data.model';
import {
  TestRunGateway,
  testRunFromRecord,
  withExecutionProgress,
} from '@domain/models/test-run/gateway/test-run.gateway';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { logError } from '@shared/utils/log-error';
import { runFromExecution, runPageNumbers } from './run.utils';

const LOAD_ERROR = 'No se pudieron cargar todas las ejecuciones. Revisa tu conexión e intenta de nuevo.';
const PAGE_SIZE = 6;

/** Qué corridas muestra la pantalla: las de una HU o, sin `huId`, todas las del usuario. */
export interface RunsScope {
  huId?: string;
  testPlanId?: string;
  testPlanTitle?: string;
  /** Textos de la corrida donde busca el buscador. */
  searchIn: (run: TestRun) => string[];
}

/** Lista de corridas: carga, búsqueda, filtro por estado, orden y páginas. */
@Injectable()
export class RunsStore {
  private readonly executions = inject(ExecutionStorageService);
  private readonly session = inject(SessionService);
  private readonly testRuns = inject(TestRunGateway);

  private readonly scope = signal<RunsScope | null>(null);
  readonly runs = signal<TestRun[]>([]);
  readonly isLoading = signal(true);
  /** Aviso cuando la base de datos falla: la lista puede estar vacía o incompleta. */
  readonly loadError = signal('');

  readonly searchQuery = signal('');
  readonly statusFilter = signal<TestRunStatus | 'all'>('all');
  readonly sortOrder = signal<'newest' | 'oldest'>('newest');
  private readonly requestedPage = signal(1);

  readonly filteredRuns = computed(() => {
    const query = this.searchQuery().toLowerCase();
    const status = this.statusFilter();
    const direction = this.sortOrder() === 'newest' ? -1 : 1;
    const texts = this.scope()?.searchIn ?? (() => []);
    return this.runs()
      .filter((run) => status === 'all' || run.status === status)
      .filter((run) => !query.trim() || texts(run).some((text) => text.toLowerCase().includes(query)))
      .sort((a, b) => direction * (a.createdAt - b.createdAt));
  });

  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.filteredRuns().length / PAGE_SIZE)));
  readonly currentPage = computed(() => (this.requestedPage() > this.totalPages() ? 1 : this.requestedPage()));
  readonly pageNumbers = computed(() => runPageNumbers(this.totalPages(), this.currentPage()));
  readonly firstShown = computed(() => (this.currentPage() - 1) * PAGE_SIZE + 1);
  readonly lastShown = computed(() => Math.min(this.currentPage() * PAGE_SIZE, this.filteredRuns().length));
  readonly visibleRuns = computed(() => this.filteredRuns().slice(this.firstShown() - 1, this.lastShown()));

  open(scope: RunsScope): Promise<void> {
    this.scope.set(scope);
    return this.load();
  }

  async load(): Promise<void> {
    const scope = this.scope();
    if (!scope) return;
    this.isLoading.set(true);
    this.loadError.set('');
    try {
      const userId = await this.session.requireUserId('No authenticated user');
      const [records, executions] = await Promise.all([
        this.orLoadError(scope.huId ? this.testRuns.listByUser(userId, scope.huId) : this.testRuns.listByUser(userId)),
        this.orLoadError(this.executions.getExecutionSummaries(scope.huId)),
      ]);

      const statuses = new Map(executions.map((exec) => [exec.id, exec.statuses]));
      const runs = records
        .map(testRunFromRecord)
        .map((run) => withExecutionProgress(run, statuses.get(run.executionId || '')));

      // Ejecuciones antiguas, sin corrida asociada
      const linkedIds = new Set(runs.map((run) => run.executionId).filter(Boolean));
      const oldRuns = executions
        .filter((exec) => !linkedIds.has(exec.id))
        .map((exec) => runFromExecution(exec, scope.testPlanId, scope.testPlanTitle));
      this.runs.set([...runs, ...oldRuns]);
    } catch (error) {
      logError('Error al cargar las ejecuciones', error);
      this.loadError.set(LOAD_ERROR);
      this.runs.set([]);
    } finally {
      this.isLoading.set(false);
    }
  }

  /** Si una de las dos consultas falla se avisa, pero se muestra lo que devolvió la otra. */
  private async orLoadError<T>(rows: Promise<T[]>): Promise<T[]> {
    try {
      return await rows;
    } catch (error) {
      logError('Error al cargar las ejecuciones', error);
      this.loadError.set(LOAD_ERROR);
      return [];
    }
  }

  search(query: string): void {
    this.searchQuery.set(query);
    this.requestedPage.set(1);
  }

  filterByStatus(status: TestRunStatus | 'all'): void {
    this.statusFilter.set(status);
    this.requestedPage.set(1);
  }

  goToPage(page: number): void {
    this.requestedPage.set(Math.min(Math.max(page, 1), this.totalPages()));
  }
}
