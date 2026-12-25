import { Injectable, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { ExecutionStore } from './execution.store';
import { CaseStatus, caseStatus } from './execution.utils';

export type StatusFilter = CaseStatus | 'all';

const PAGE_SIZE = 10;
/**
 * Alto aproximado del menú ⋮: si no cabe debajo del botón, se abre hacia arriba. En móvil las opciones
 * son más altas, para tocarlas con el dedo.
 */
const menuHeight = (): number => (window.innerWidth < 768 ? 430 : 230);

/** Lista de escenarios: filtros, páginas, escenario abierto, menú de acciones y estado de los pasos. */
@Injectable()
export class CaseListStore {
  private readonly exec = inject(ExecutionStore);
  private readonly toast = inject(ToastService);

  readonly statusFilter = signal<StatusFilter>('all');
  readonly search = signal('');
  private readonly requestedPage = signal(1);
  /** Escenario abierto (su lugar en la ejecución), o -1. */
  readonly expanded = signal(-1);
  /** Menú ⋮ abierto: de qué escenario es y dónde se muestra. */
  readonly menu = signal<{ index: number; top: number; left: number } | null>(null);

  readonly rows = computed(() => this.exec.cases().map((tc, index) => ({ tc, index, status: caseStatus(tc) })));

  readonly filtered = computed(() => {
    const filter = this.statusFilter();
    const text = this.search().toLowerCase();
    return this.rows().filter(
      ({ tc, status }) => (filter === 'all' || status === filter) && tc.title.toLowerCase().includes(text),
    );
  });

  readonly totalPages = computed(() => Math.ceil(this.filtered().length / PAGE_SIZE));
  readonly currentPage = computed(() => Math.max(1, Math.min(this.requestedPage(), this.totalPages())));
  readonly pageNumbers = computed(() => pageNumbers(this.totalPages(), this.currentPage()));
  private readonly pageStart = computed(() => (this.currentPage() - 1) * PAGE_SIZE);
  readonly paginated = computed(() => this.filtered().slice(this.pageStart(), this.pageStart() + PAGE_SIZE));
  readonly pageRange = computed(() => ({
    from: this.pageStart() + 1,
    to: this.pageStart() + this.paginated().length,
  }));

  /** Cuántos escenarios hay en cada estado. */
  readonly counts = computed(() => {
    const counts: Record<CaseStatus, number> = { pending: 0, 'in-progress': 0, completed: 0, failed: 0 };
    for (const { status } of this.rows()) counts[status]++;
    return counts;
  });

  // ── Filtros y páginas ──

  filterByStatus(status: StatusFilter): void {
    this.statusFilter.set(status);
    this.requestedPage.set(1);
  }

  searchFor(text: string): void {
    this.search.set(text);
    this.requestedPage.set(1);
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages()) return;
    this.requestedPage.set(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Quita los filtros y muestra ese escenario abierto. */
  reveal(index: number): void {
    this.filterByStatus('all');
    this.searchFor('');
    this.requestedPage.set(Math.floor(index / PAGE_SIZE) + 1);
    this.expanded.set(index);
  }

  // ── Filas ──

  toggle(index: number): void {
    this.expanded.update((expanded) => (expanded === index ? -1 : index));
  }

  toggleMenu(index: number, event: MouseEvent): void {
    event.stopPropagation();
    const { top, bottom, right } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const height = menuHeight();
    const opensUp = bottom + height > window.innerHeight;
    // Con el celular acostado no cabe ni arriba ni abajo: se pega al borde y las opciones se desplazan.
    const position = { index, top: opensUp ? Math.max(12, top - height - 6) : bottom + 6, left: right };
    this.menu.update((menu) => (menu?.index === index ? null : position));
  }

  closeMenu(): void {
    this.menu.set(null);
  }

  // ── Pasos ──

  selectStep(caseIndex: number, stepIndex: number): void {
    this.exec.activate(caseIndex, stepIndex);
    void this.exec.hydrateCurrentStep();
  }

  async setStepStatus(caseIndex: number, stepIndex: number, status: CaseStatus): Promise<void> {
    if (!this.exec.cases()[caseIndex]?.steps[stepIndex]) return;
    this.exec.patchStep(caseIndex, stepIndex, { status });
    this.exec.patchCase(caseIndex, { status: caseStatus(this.exec.cases()[caseIndex]) });
    await this.exec.saveProgress();
  }

  async setCaseStatus(index: number, status: CaseStatus): Promise<void> {
    const tc = this.exec.cases()[index];
    if (!tc) return;
    this.exec.patchCase(index, { status, steps: tc.steps.map((step) => ({ ...step, status })) });
    await this.exec.saveProgress();
    this.toast.success('Estado actualizado');
  }
}

/** Botones de página: todas hasta 7; con más, la primera, la última y las vecinas (`-1` es "..."). */
function pageNumbers(total: number, current: number): number[] {
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (total <= 7) return range(1, total);
  if (current <= 4) return [...range(1, 5), -1, total];
  if (current >= total - 3) return [1, -1, ...range(total - 4, total)];
  return [1, -1, ...range(current - 1, current + 1), -1, total];
}
