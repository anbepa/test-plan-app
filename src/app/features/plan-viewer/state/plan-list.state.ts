import { ChangeDetectorRef, inject } from '@angular/core';
import { DatabaseService, DbTestPlanWithRelations } from '@core/database/database.service';
import { ToastService } from '@core/services/toast.service';

/** Lista de planes: carga, filtros, paginación, selección y eliminación. */
export abstract class PlanListState {
  /** Abre el detalle de un plan. */
  abstract selectTestPlan(testPlan: Partial<DbTestPlanWithRelations>): Promise<void>;

  protected databaseService = inject(DatabaseService);
  protected cdr = inject(ChangeDetectorRef);
  protected toastService = inject(ToastService);

  testPlans: Partial<DbTestPlanWithRelations>[] = [];
  filteredTestPlans: Partial<DbTestPlanWithRelations>[] = [];
  selectedTestPlan: DbTestPlanWithRelations | null = null;
  isLoading: boolean = true;
  errorMessage: string = '';

  searchQuery: string = '';
  selectedSprintFilter: string = 'all';
  selectedCellFilter: string = 'all';
  selectedPlanIds: string[] = [];

  currentPage: number = 1;
  itemsPerPage: number = 6;
  totalPages: number = 1;
  paginatedTestPlans: Partial<DbTestPlanWithRelations>[] = [];

  // Modal de confirmación
  isDeleteModalOpen: boolean = false;
  testPlanToDelete: Partial<DbTestPlanWithRelations> | null = null;
  testPlansToDelete: Partial<DbTestPlanWithRelations>[] = [];
  deleteModalMessage: string = '';

  async loadTestPlans(showLoading: boolean = true) {
    if (showLoading) {
      this.isLoading = true;
    }
    this.errorMessage = '';

    try {
      this.testPlans = await this.databaseService.getTestPlanHeaders();

      if (this.testPlans.length === 0) {
        this.errorMessage = 'No hay test plans guardados en la base de datos.';
      }

      this.applyFilters();
    } catch (error) {
      console.error('❌ Error cargando test plans:', error);
      this.errorMessage = 'Error al cargar los test plans. Verifica la consola para más detalles.';
    } finally {
      if (showLoading) {
        this.isLoading = false;
      }
    }
  }

  applyFilters(): void {
    const availableSprints = new Set<string>();
    const availableCells = new Set<string>();

    this.testPlans.forEach((tp) => {
      const normalizedCell = this.normalizeCell(tp.cell_name);
      if (normalizedCell) {
        availableCells.add(normalizedCell);
      }
      tp.user_stories?.forEach((us: any) => {
        const normalizedSprint = this.normalizeSprint(us.sprint);
        if (normalizedSprint) {
          availableSprints.add(normalizedSprint);
        }
      });
    });

    if (this.selectedSprintFilter !== 'all' && !availableSprints.has(this.normalizeSprint(this.selectedSprintFilter))) {
      this.selectedSprintFilter = 'all';
    }

    if (this.selectedCellFilter !== 'all' && !availableCells.has(this.normalizeCell(this.selectedCellFilter))) {
      this.selectedCellFilter = 'all';
    }

    let filtered = [...this.testPlans];

    if (this.searchQuery.trim()) {
      const query = this.searchQuery.toLowerCase();
      filtered = filtered.filter(
        (tp) =>
          tp.title?.toLowerCase().includes(query) ||
          tp.user_stories?.some(
            (us: any) =>
              us.title?.toLowerCase().includes(query) || this.normalizeSprint(us.sprint).toLowerCase().includes(query),
          ),
      );
    }

    if (this.selectedSprintFilter && this.selectedSprintFilter !== 'all') {
      const normalizedSelectedSprint = this.normalizeSprint(this.selectedSprintFilter);
      filtered = filtered.filter((tp) => {
        // Usar main_sprint de la vista o buscar en user_stories si existen (compatibilidad)
        const sprint = (tp as any).main_sprint || this.getMainSprint(tp);
        return this.normalizeSprint(sprint) === normalizedSelectedSprint;
      });
    }

    if (this.selectedCellFilter && this.selectedCellFilter !== 'all') {
      const normalizedSelectedCell = this.normalizeCell(this.selectedCellFilter);
      filtered = filtered.filter((tp) => this.normalizeCell(tp.cell_name) === normalizedSelectedCell);
    }

    this.filteredTestPlans = filtered;
    this.selectedPlanIds = this.selectedPlanIds.filter((id) => this.filteredTestPlans.some((tp) => tp.id === id));

    this.currentPage = 1;
    this.updatePagination();
  }

  updatePagination(): void {
    this.totalPages = Math.ceil(this.filteredTestPlans.length / this.itemsPerPage);

    if (this.currentPage > this.totalPages && this.totalPages > 0) {
      this.currentPage = this.totalPages;
    }

    const startIndex = (this.currentPage - 1) * this.itemsPerPage;
    const endIndex = startIndex + this.itemsPerPage;

    this.paginatedTestPlans = this.filteredTestPlans.slice(startIndex, endIndex);
  }

  goToPage(page: number): void {
    if (page >= 1 && page <= this.totalPages) {
      this.currentPage = page;
      this.updatePagination();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  nextPage(): void {
    this.goToPage(this.currentPage + 1);
  }

  previousPage(): void {
    this.goToPage(this.currentPage - 1);
  }

  getPageNumbers(): number[] {
    const pages: number[] = [];
    const maxPagesToShow = 5;

    if (this.totalPages <= maxPagesToShow) {
      for (let i = 1; i <= this.totalPages; i++) {
        pages.push(i);
      }
    } else {
      // Mostrar páginas con elipsis
      if (this.currentPage <= 3) {
        pages.push(1, 2, 3, 4, -1, this.totalPages);
      } else if (this.currentPage >= this.totalPages - 2) {
        pages.push(1, -1, this.totalPages - 3, this.totalPages - 2, this.totalPages - 1, this.totalPages);
      } else {
        pages.push(1, -1, this.currentPage - 1, this.currentPage, this.currentPage + 1, -1, this.totalPages);
      }
    }

    return pages;
  }

  onSearchChange(): void {
    this.applyFilters();
  }

  onSprintFilterChange(): void {
    this.applyFilters();
  }

  private normalizeSprint(value: unknown): string {
    if (value === null || value === undefined) return '';
    return String(value).trim();
  }

  private normalizeCell(value: unknown): string {
    if (value === null || value === undefined) return '';
    return String(value).trim();
  }

  getAvailableSprints(): string[] {
    const sprints = new Set<string>();
    this.testPlans.forEach((tp) => {
      const mainSprint = (tp as any).main_sprint || this.getMainSprint(tp);
      const normalizedSprint = this.normalizeSprint(mainSprint);
      if (normalizedSprint && normalizedSprint !== 'Sin Sprint') {
        sprints.add(normalizedSprint);
      }
    });
    return Array.from(sprints).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  }

  getAvailableCells(): string[] {
    const cells = new Set<string>();
    this.testPlans.forEach((tp) => {
      const normalizedCell = this.normalizeCell(tp.cell_name);
      if (normalizedCell) {
        cells.add(normalizedCell);
      }
    });
    return Array.from(cells).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  }

  onCellFilterChange(): void {
    this.applyFilters();
  }

  getMainSprint(testPlan: Partial<DbTestPlanWithRelations>): string {
    // Si viene de la vista optimizada
    if ((testPlan as any).main_sprint) return (testPlan as any).main_sprint;

    const sprints = testPlan.user_stories?.map((us: any) => us.sprint).filter(Boolean) || [];
    const sprintCounts = sprints.reduce((acc: any, sprint: string) => {
      acc[sprint] = (acc[sprint] || 0) + 1;
      return acc;
    }, {});

    return Object.keys(sprintCounts).length > 0
      ? Object.keys(sprintCounts).reduce((a, b) => (sprintCounts[a] > sprintCounts[b] ? a : b))
      : 'Sin Sprint';
  }

  isPlanSelected(testPlan: Partial<DbTestPlanWithRelations>): boolean {
    if (!testPlan.id) return false;
    return this.selectedPlanIds.includes(testPlan.id);
  }

  onPlanSelectionChange(testPlan: Partial<DbTestPlanWithRelations>, checked: boolean): void {
    if (!testPlan.id) return;

    if (checked) {
      if (!this.selectedPlanIds.includes(testPlan.id)) {
        this.selectedPlanIds = [...this.selectedPlanIds, testPlan.id];
      }
      return;
    }

    this.selectedPlanIds = this.selectedPlanIds.filter((id) => id !== testPlan.id);
  }

  areAllVisiblePlansSelected(): boolean {
    const visibleIds = this.paginatedTestPlans.map((tp) => tp.id).filter((id): id is string => !!id);

    if (visibleIds.length === 0) return false;
    return visibleIds.every((id) => this.selectedPlanIds.includes(id));
  }

  onToggleSelectAllVisible(checked: boolean): void {
    const visibleIds = this.paginatedTestPlans.map((tp) => tp.id).filter((id): id is string => !!id);

    if (!checked) {
      this.selectedPlanIds = this.selectedPlanIds.filter((id) => !visibleIds.includes(id));
      return;
    }

    const currentSelection = new Set(this.selectedPlanIds);
    visibleIds.forEach((id) => currentSelection.add(id));
    this.selectedPlanIds = Array.from(currentSelection);
  }

  getSelectedPlans(): Partial<DbTestPlanWithRelations>[] {
    return this.filteredTestPlans.filter((tp) => !!tp.id && this.selectedPlanIds.includes(tp.id));
  }

  viewSelectedPlan(): void {
    const selectedPlans = this.getSelectedPlans();
    if (selectedPlans.length !== 1) {
      this.toastService.warning('Selecciona un solo registro para ver detalle');
      return;
    }

    this.selectTestPlan(selectedPlans[0]);
  }

  viewPlanDirectly(plan: Partial<DbTestPlanWithRelations>): void {
    this.selectTestPlan(plan);
  }

  clearSelection(): void {
    this.selectedPlanIds = [];
  }

  deleteSinglePlan(plan: Partial<DbTestPlanWithRelations>, event: MouseEvent): void {
    event.stopPropagation();
    this.deleteTestPlan(plan);
  }

  deleteSelectedPlans(): void {
    const selectedPlans = this.getSelectedPlans();
    if (selectedPlans.length === 0) {
      this.toastService.warning('Selecciona al menos un registro para eliminar');
      return;
    }

    if (selectedPlans.length === 1) {
      this.deleteTestPlan(selectedPlans[0]);
      return;
    }

    this.testPlansToDelete = selectedPlans;
    this.testPlanToDelete = null;
    this.deleteModalMessage = `¿Estás seguro de eliminar ${selectedPlans.length} test plans?\n\nEsta acción no se puede deshacer.`;
    this.isDeleteModalOpen = true;
    this.cdr.detectChanges();
  }

  // Agrupar test plans por sprint
  getGroupedTestPlans(): { sprint: string; plans: Partial<DbTestPlanWithRelations>[] }[] {
    const grouped = new Map<string, Partial<DbTestPlanWithRelations>[]>();

    this.paginatedTestPlans.forEach((tp) => {
      const mainSprint = (tp as any).main_sprint || this.getMainSprint(tp);

      if (!grouped.has(mainSprint)) {
        grouped.set(mainSprint, []);
      }
      grouped.get(mainSprint)?.push(tp);
    });

    return Array.from(grouped.entries())
      .map(([sprint, plans]) => ({ sprint, plans }))
      .sort((a, b) => {
        if (a.sprint === 'Sin Sprint') return 1;
        if (b.sprint === 'Sin Sprint') return -1;
        return b.sprint.localeCompare(a.sprint);
      });
  }

  formatDate(dateString: string | undefined): string {
    if (!dateString) return 'N/A';
    const date = new Date(dateString);
    return date.toLocaleDateString('es-ES', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }

  getFullDateTime(dateString: string | undefined): string {
    if (!dateString) return 'N/A';
    const date = new Date(dateString);
    return date.toLocaleDateString('es-ES', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  toSentenceCase(text: string | undefined): string {
    if (!text) return '';
    // Separar por espacios y caracteres especiales, convertir a minúsculas excepto la primera letra
    const words = text.toLowerCase().split(/(\s+|-)/);
    return words
      .map((word, index) => {
        if (index === 0 || !word.trim()) return word;
        return word.charAt(0).toUpperCase() + word.slice(1);
      })
      .join('');
  }

  getUserStoriesCount(testPlan: Partial<DbTestPlanWithRelations>): number {
    if ((testPlan as any).user_stories_count !== undefined) {
      return (testPlan as any).user_stories_count;
    }
    return testPlan.user_stories?.length || 0;
  }

  getTestCaseCount(testPlan: Partial<DbTestPlanWithRelations>): number {
    if ((testPlan as any).test_cases_count !== undefined) {
      return (testPlan as any).test_cases_count;
    }
    return (
      testPlan.user_stories?.reduce((total: number, us: any) => {
        return total + (us.test_cases?.length || 0);
      }, 0) || 0
    );
  }

  getTotalStepsCount(testPlan: Partial<DbTestPlanWithRelations>): number {
    if ((testPlan as any).test_case_steps_count !== undefined) {
      return (testPlan as any).test_case_steps_count;
    }
    return (
      testPlan.user_stories?.reduce((total: number, us: any) => {
        return (
          total +
          (us.test_cases?.reduce((tcTotal: number, tc: any) => {
            return tcTotal + (tc.test_case_steps?.length || 0);
          }, 0) || 0)
        );
      }, 0) || 0
    );
  }

  protected async refreshPlanHeaderInList(planId: string): Promise<void> {
    try {
      const freshHeader = await this.databaseService.getTestPlanHeaderById(planId);
      if (freshHeader) {
        this.testPlans = this.testPlans.map((tp) => (tp.id === planId ? freshHeader : tp));
      }
    } catch (error) {
      console.warn('⚠️ No se pudo refrescar header del plan, recargando lista completa:', error);
      await this.loadTestPlans(false);
    }
    this.applyFilters();
    this.cdr.detectChanges();
  }

  // === ELIMINAR TEST PLAN ===

  onDeleteButtonPointerDown(event: PointerEvent, testPlan: Partial<DbTestPlanWithRelations>): void {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    this.deleteTestPlan(testPlan);
  }

  deleteTestPlan(testPlan: Partial<DbTestPlanWithRelations>) {
    this.testPlansToDelete = [testPlan];
    this.testPlanToDelete = testPlan;
    this.deleteModalMessage = `¿Estás seguro de eliminar "${testPlan.title}"?\n\nEsta acción no se puede deshacer.`;
    this.isDeleteModalOpen = true;
    this.cdr.detectChanges();
  }

  onCancelDeleteTestPlan(): void {
    this.isDeleteModalOpen = false;
    this.testPlanToDelete = null;
    this.testPlansToDelete = [];
  }

  async onConfirmDelete() {
    const plansToDelete =
      this.testPlansToDelete.length > 0
        ? [...this.testPlansToDelete]
        : this.testPlanToDelete
          ? [this.testPlanToDelete]
          : [];

    if (plansToDelete.length === 0) return;

    this.isDeleteModalOpen = false;
    this.testPlanToDelete = null;
    this.testPlansToDelete = [];

    const targetIds = plansToDelete.map((plan) => plan.id).filter((id): id is string => !!id);

    if (targetIds.length === 0) {
      this.toastService.error('No se encontró un ID válido para eliminar');
      return;
    }

    // Optimistic UI: quitar de la vista en línea mientras se confirma en BD
    const previousTestPlans = [...this.testPlans];
    const previousSelectedPlanIds = [...this.selectedPlanIds];
    const previousSelectedTestPlan = this.selectedTestPlan;

    this.testPlans = this.testPlans.filter((plan) => !plan.id || !targetIds.includes(plan.id));
    this.selectedPlanIds = this.selectedPlanIds.filter((id) => !targetIds.includes(id));
    if (this.selectedTestPlan?.id && targetIds.includes(this.selectedTestPlan.id)) {
      this.selectedTestPlan = null;
    }
    this.applyFilters();
    this.cdr.detectChanges();

    const loadingToastId = this.toastService.loading(
      plansToDelete.length === 1 ? 'Eliminando test plan...' : `Eliminando ${plansToDelete.length} test plans...`,
    );

    try {
      const deletedIds: string[] = [];
      const failedIds: string[] = [];

      for (const id of targetIds) {
        const success = await this.databaseService.deleteTestPlan(id);
        if (success) {
          deletedIds.push(id);
        } else {
          failedIds.push(id);
        }
      }

      this.toastService.dismiss(loadingToastId);

      if (failedIds.length === 0) {
        this.toastService.success(
          deletedIds.length === 1
            ? 'Test plan eliminado exitosamente'
            : `${deletedIds.length} test plans eliminados exitosamente`,
        );
      } else {
        // Rehidratar estado real desde BD para evitar desalineación
        await this.loadTestPlans(false);
        this.selectedPlanIds = previousSelectedPlanIds.filter((id) => this.testPlans.some((tp) => tp.id === id));
        this.selectedTestPlan = previousSelectedTestPlan?.id
          ? targetIds.includes(previousSelectedTestPlan.id)
            ? null
            : previousSelectedTestPlan
          : previousSelectedTestPlan;

        this.toastService.warning(
          `Se eliminaron ${deletedIds.length} de ${targetIds.length} test plans. Revisa permisos/políticas en BD.`,
        );
        return;
      }

      // Refrescar desde BD para reflejar estado persistido y contadores correctos
      await this.loadTestPlans(false);
      this.selectedPlanIds = this.selectedPlanIds.filter((id) => !deletedIds.includes(id));
    } catch (error) {
      console.error('❌ Error:', error);
      this.toastService.dismiss(loadingToastId);

      // Rollback local ante error inesperado
      this.testPlans = previousTestPlans;
      this.selectedPlanIds = previousSelectedPlanIds;
      this.selectedTestPlan = previousSelectedTestPlan;
      this.applyFilters();
      this.cdr.detectChanges();

      this.toastService.error('Error al eliminar el test plan');
    }
  }
}
