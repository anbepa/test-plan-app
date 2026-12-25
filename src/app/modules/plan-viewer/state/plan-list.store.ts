import { Injectable, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { DatabaseService, DbTestPlanWithRelations } from '@domain/usecases/data/database.service';
import { logError, logWarning } from '@shared/utils/log-error';
import {
  ALL,
  PlanListItem,
  availableCells,
  availableSprints,
  filterPlans,
  normalize,
  pageNumbers,
} from '../plan-list.utils';

const PAGE_SIZE = 6;

/** Lista de planes: carga, filtros, paginación, selección y eliminación. */
@Injectable()
export class PlanListStore {
  private readonly databaseService = inject(DatabaseService);
  private readonly toastService = inject(ToastService);

  readonly testPlans = signal<PlanListItem[]>([]);
  /** Plan abierto; `null` = se ve la lista. */
  readonly selectedTestPlan = signal<DbTestPlanWithRelations | null>(null);
  readonly isLoading = signal(true);
  readonly errorMessage = signal('');

  readonly searchQuery = signal('');
  readonly selectedSprintFilter = signal(ALL);
  readonly selectedCellFilter = signal(ALL);
  readonly availableSprints = computed(() => availableSprints(this.testPlans()));
  readonly availableCells = computed(() => availableCells(this.testPlans()));
  readonly filteredTestPlans = computed(() =>
    filterPlans(this.testPlans(), {
      query: this.searchQuery(),
      sprint: this.selectedSprintFilter(),
      cell: this.selectedCellFilter(),
    }),
  );

  readonly currentPage = signal(1);
  readonly totalPages = computed(() => Math.ceil(this.filteredTestPlans().length / PAGE_SIZE));
  readonly pageNumbers = computed(() => pageNumbers(this.totalPages(), this.currentPage()));
  readonly firstVisible = computed(() => (this.currentPage() - 1) * PAGE_SIZE);
  readonly lastVisible = computed(() => Math.min(this.currentPage() * PAGE_SIZE, this.filteredTestPlans().length));
  readonly paginatedTestPlans = computed(() => this.filteredTestPlans().slice(this.firstVisible(), this.lastVisible()));

  readonly selectedPlanIds = signal<string[]>([]);
  private readonly visibleIds = computed(() => idsOf(this.paginatedTestPlans()));
  readonly allVisibleSelected = computed(
    () => this.visibleIds().length > 0 && this.visibleIds().every((id) => this.selectedPlanIds().includes(id)),
  );

  /** Planes que se van a borrar cuando el usuario confirme. */
  readonly testPlansToDelete = signal<PlanListItem[]>([]);
  readonly isDeleteModalOpen = signal(false);
  readonly deleteModalMessage = signal('');

  async loadTestPlans(showLoading = true): Promise<void> {
    if (showLoading) this.isLoading.set(true);
    this.errorMessage.set('');
    try {
      this.testPlans.set(await this.databaseService.getTestPlanHeaders());
      this.applyFilters();
    } catch (error) {
      logError('Error cargando test plans', error);
      this.errorMessage.set('No se pudieron cargar los planes de prueba. Revisa tu conexión e intenta de nuevo.');
    } finally {
      if (showLoading) this.isLoading.set(false);
    }
  }

  /** Tras cambiar un filtro o la lista: quita filtros que ya no existen, selección oculta y vuelve a la página 1. */
  applyFilters(): void {
    const sprint = this.selectedSprintFilter();
    if (sprint !== ALL && !this.availableSprints().includes(normalize(sprint))) this.selectedSprintFilter.set(ALL);
    const cell = this.selectedCellFilter();
    if (cell !== ALL && !this.availableCells().includes(normalize(cell))) this.selectedCellFilter.set(ALL);

    const filteredIds = idsOf(this.filteredTestPlans());
    this.selectedPlanIds.update((selected) => selected.filter((id) => filteredIds.includes(id)));
    this.currentPage.set(1);
  }

  search(query: string): void {
    this.searchQuery.set(query);
    this.applyFilters();
  }

  clearFilters(): void {
    this.selectedSprintFilter.set(ALL);
    this.selectedCellFilter.set(ALL);
    this.search('');
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages()) return;
    this.currentPage.set(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  isPlanSelected(plan: PlanListItem): boolean {
    return !!plan.id && this.selectedPlanIds().includes(plan.id);
  }

  onPlanSelectionChange({ id }: PlanListItem, checked: boolean): void {
    if (!id) return;
    this.selectedPlanIds.update((selected) => {
      const others = selected.filter((selectedId) => selectedId !== id);
      return checked ? [...others, id] : others;
    });
  }

  onToggleSelectAllVisible(checked: boolean): void {
    const visible = this.visibleIds();
    this.selectedPlanIds.update((selected) =>
      checked ? [...new Set([...selected, ...visible])] : selected.filter((id) => !visible.includes(id)),
    );
  }

  clearSelection(): void {
    this.selectedPlanIds.set([]);
  }

  /** Pide confirmar el borrado de los planes seleccionados. */
  deleteSelectedPlans(): void {
    const selected = this.filteredTestPlans().filter((plan) => this.isPlanSelected(plan));
    if (!selected.length) {
      this.toastService.warning('Selecciona al menos un registro para eliminar');
      return;
    }
    this.askDelete(selected);
  }

  askDelete(plans: PlanListItem[]): void {
    const target = plans.length === 1 ? `"${plans[0].title}"` : `${plans.length} test plans`;
    this.testPlansToDelete.set(plans);
    this.deleteModalMessage.set(`¿Estás seguro de eliminar ${target}?\n\nEsta acción no se puede deshacer.`);
    this.isDeleteModalOpen.set(true);
  }

  closeDeleteModal(): void {
    this.isDeleteModalOpen.set(false);
    this.testPlansToDelete.set([]);
  }

  async onConfirmDelete(): Promise<void> {
    const plans = this.testPlansToDelete();
    this.closeDeleteModal();
    if (!plans.length) return;
    const ids = idsOf(plans);
    if (!ids.length) {
      this.toastService.error('No se encontró un ID válido para eliminar');
      return;
    }

    // Se quitan de la vista mientras se confirma en la BD; si algo falla se vuelve a lo anterior.
    const undo = this.hidePlans(ids);
    const loadingToastId = this.toastService.loading(
      plans.length === 1 ? 'Eliminando test plan...' : `Eliminando ${plans.length} test plans...`,
    );
    try {
      const deleted = await this.deleteInDatabase(ids);
      this.toastService.dismiss(loadingToastId);
      await this.reloadAfterDelete(ids, deleted, undo.selectedPlanIds);
    } catch (error) {
      logError('Error al eliminar planes', error);
      this.toastService.dismiss(loadingToastId);
      this.testPlans.set(undo.testPlans);
      this.selectedPlanIds.set(undo.selectedPlanIds);
      this.selectedTestPlan.set(undo.selectedTestPlan);
      this.applyFilters();
      this.toastService.error('Error al eliminar el test plan');
    }
  }

  private hidePlans(ids: string[]) {
    const previous = {
      testPlans: this.testPlans(),
      selectedPlanIds: this.selectedPlanIds(),
      selectedTestPlan: this.selectedTestPlan(),
    };
    this.testPlans.update((plans) => plans.filter((plan) => !plan.id || !ids.includes(plan.id)));
    this.selectedTestPlan.update((plan) => (plan?.id && ids.includes(plan.id) ? null : plan));
    this.applyFilters();
    return previous;
  }

  private async deleteInDatabase(ids: string[]): Promise<string[]> {
    const deleted: string[] = [];
    for (const id of ids) {
      if (await this.databaseService.deleteTestPlan(id)) deleted.push(id);
    }
    return deleted;
  }

  /** Avisa el resultado y vuelve a leer la lista; los que no se pudieron borrar quedan seleccionados. */
  private async reloadAfterDelete(ids: string[], deleted: string[], previousSelection: string[]): Promise<void> {
    if (deleted.length === ids.length) {
      this.toastService.success(
        deleted.length === 1
          ? 'Test plan eliminado exitosamente'
          : `${deleted.length} test plans eliminados exitosamente`,
      );
      await this.loadTestPlans(false);
      return;
    }
    await this.loadTestPlans(false);
    const existing = idsOf(this.testPlans());
    this.selectedPlanIds.set(previousSelection.filter((id) => existing.includes(id)));
    this.toastService.warning(
      `Se eliminaron ${deleted.length} de ${ids.length} test plans. Revisa permisos/políticas en BD.`,
    );
  }

  /** Vuelve a leer una fila de la lista (sprint y totales) después de cambiar el plan. */
  async refreshPlanHeader(planId: string): Promise<void> {
    try {
      const freshHeader = await this.databaseService.getTestPlanHeaderById(planId);
      if (freshHeader) {
        this.testPlans.update((plans) => plans.map((plan) => (plan.id === planId ? freshHeader : plan)));
      }
    } catch (error) {
      logWarning('No se pudo refrescar header del plan, recargando lista completa', error);
      await this.loadTestPlans(false);
    }
    this.applyFilters();
  }
}

function idsOf(plans: PlanListItem[]): string[] {
  return plans.map((plan) => plan.id).filter((id): id is string => !!id);
}
