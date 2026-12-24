import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { DbTestPlanWithRelations } from '@domain/usecases/data/database.service';
import { HUData } from '@domain/models/hu-data.model';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';

import { PlanSectionsState } from './plan-sections.state';
import { logError } from '@shared/utils/log-error';

/** Historias de usuario del plan abierto: paginación, selección, navegación a sus escenarios y eliminación. */
export abstract class PlanHusState extends PlanSectionsState {
  protected router = inject(Router);
  private huSyncService = inject(HuSyncService);
  isDeleteHuModalOpen: boolean = false;
  huToDelete: HUData | null = null;
  husToDelete: HUData[] = [];
  deleteHuModalMessage: string = '';
  paginatedHuList: HUData[] = [];
  huCurrentPage: number = 1;
  huItemsPerPage: number = 5;
  huTotalPages: number = 1;
  selectedHuIds: string[] = [];
  huActionsMenuOpenId: string | null = null;

  convertDbTestPlanToHUList(testPlan: DbTestPlanWithRelations) {
    this.huList = this.mapper.mapDbTestPlanToHUList(testPlan);
    this.huCurrentPage = 1;
    this.updateHuPagination();
    this.selectedHuIds = [];
  }

  getHuTechnique(hu: HUData): string {
    return hu.originalInput?.selectedTechnique || 'N/A';
  }

  isHuSelected(hu: HUData): boolean {
    return this.selectedHuIds.includes(hu.id);
  }

  onHuSelectionChange(hu: HUData, checked: boolean): void {
    if (checked) {
      if (!this.selectedHuIds.includes(hu.id)) {
        this.selectedHuIds = [...this.selectedHuIds, hu.id];
      }
      return;
    }

    this.selectedHuIds = this.selectedHuIds.filter((id) => id !== hu.id);
  }

  areAllVisibleHusSelected(): boolean {
    const visibleIds = this.paginatedHuList.map((hu) => hu.id);
    if (visibleIds.length === 0) return false;
    return visibleIds.every((id) => this.selectedHuIds.includes(id));
  }

  onToggleSelectAllVisibleHus(checked: boolean): void {
    const visibleIds = this.paginatedHuList.map((hu) => hu.id);

    if (!checked) {
      this.selectedHuIds = this.selectedHuIds.filter((id) => !visibleIds.includes(id));
      return;
    }

    const currentSelection = new Set(this.selectedHuIds);
    visibleIds.forEach((id) => currentSelection.add(id));
    this.selectedHuIds = Array.from(currentSelection);
  }

  getSelectedHus(): HUData[] {
    return this.huList.filter((hu) => this.selectedHuIds.includes(hu.id));
  }

  async getHuWithTestCasesLoaded(hu: HUData): Promise<HUData> {
    if (!hu.detailedTestCases || hu.detailedTestCases.length === 0) {
      if (hu.testCasesCount && hu.testCasesCount > 0) {
        this.isLoading = true;
        try {
          const fullHuDb = await this.databaseService.getUserStoryWithTestCases(hu.dbUuid || '');
          if (fullHuDb) {
            const mappedList = this.mapper.mapDbTestPlanToHUList({ user_stories: [fullHuDb] });
            if (mappedList && mappedList.length > 0) {
              return mappedList[0];
            }
          }
        } finally {
          this.isLoading = false;
        }
      }
    }
    return hu;
  }

  async openHUScenarios(hu: HUData, event?: Event): Promise<void> {
    event?.stopPropagation();
    this.huActionsMenuOpenId = null;

    if (!this.selectedTestPlan?.id) {
      this.toastService.warning('No hay un plan de pruebas seleccionado.');
      return;
    }

    const loadedHu = await this.getHuWithTestCasesLoaded(hu);

    this.router.navigate(['/viewer/hu-scenarios'], {
      queryParams: {
        huId: loadedHu.dbUuid || loadedHu.id,
        testPlanId: this.selectedTestPlan.id,
      },
      state: {
        hu: loadedHu,
        testPlanId: this.selectedTestPlan.id,
        testPlanTitle: this.testPlanTitle || '',
      },
    });
  }

  requestDeleteSelectedHU(): void {
    const selectedHus = this.getSelectedHus();
    if (selectedHus.length === 0) {
      this.toastService.warning('Selecciona al menos una HU para borrar');
      return;
    }

    this.husToDelete = [...selectedHus];
    this.huToDelete = selectedHus[0] || null;
    this.deleteHuModalMessage =
      selectedHus.length === 1
        ? `¿Deseas borrar la HU "${selectedHus[0].id}: ${selectedHus[0].title}"?\n\nEsta acción eliminará también sus casos y pasos.`
        : `¿Deseas borrar ${selectedHus.length} HUs seleccionadas?\n\nEsta acción eliminará también sus casos y pasos.`;
    this.isDeleteHuModalOpen = true;
  }

  addNewHU(): void {
    if (!this.selectedTestPlan?.id) {
      this.toastService.warning('No hay un plan de pruebas seleccionado.');
      return;
    }

    this.router.navigate(['/generator'], {
      state: {
        appendToTestPlanId: this.selectedTestPlan.id,
        testPlanTitle: this.testPlanTitle,
        repositoryLink: this.repositoryLink,
        outOfScopeContent: this.outOfScopeContent,
        strategyContent: this.strategyContent,
        limitationsContent: this.limitationsContent,
        assumptionsContent: this.assumptionsContent,
        teamContent: this.teamContent,
        cellName: this.selectedTestPlan.cell_name || '',
        initialSprint: this.huList[this.huList.length - 1]?.sprint || '',
        huList: this.huList,
      },
    });
  }

  async onConfirmDeleteHU(): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      return;
    }

    const husToDelete = this.husToDelete.length > 0 ? [...this.husToDelete] : this.huToDelete ? [this.huToDelete] : [];

    if (husToDelete.length === 0) {
      return;
    }

    this.isDeleteHuModalOpen = false;
    this.huToDelete = null;
    this.husToDelete = [];

    const previousHuList = [...this.huList];
    const previousSelectedHuIds = [...this.selectedHuIds];
    const previousUserStories = this.selectedTestPlan.user_stories
      ? [...this.selectedTestPlan.user_stories]
      : undefined;
    const planId = this.selectedTestPlan.id!;

    this.syncDetailViewAfterDelete(husToDelete);
    this.cdr.detectChanges();

    const loadingToastId = this.toastService.loading(
      husToDelete.length === 1 ? 'Borrando HU y sincronizando cambios...' : 'Borrando HUs y sincronizando cambios...',
    );
    try {
      await this.savePlanToDatabase();
      // Recargar header desde BD para que sprint/contadores sean exactos
      await this.refreshPlanHeaderInList(planId);
      this.toastService.update(loadingToastId, {
        type: 'success',
        message:
          husToDelete.length === 1
            ? `HU "${husToDelete[0].id}" borrada correctamente`
            : `${husToDelete.length} HUs borradas correctamente`,
        duration: 4000,
      });
    } catch (error) {
      this.huList = previousHuList;
      this.updateHuPagination();
      this.selectedHuIds = previousSelectedHuIds;
      if (this.selectedTestPlan) {
        this.selectedTestPlan.user_stories = previousUserStories;
      }
      // Recargar header para revertir también la vista de lista
      await this.refreshPlanHeaderInList(planId).catch(() => {});
      this.cdr.detectChanges();

      this.toastService.update(loadingToastId, {
        type: 'error',
        message:
          husToDelete.length === 1
            ? 'No se pudo borrar la HU en base de datos'
            : 'No se pudieron borrar las HUs en base de datos',
        duration: 5000,
      });
      logError('Error al borrar HU', error);
    }
  }

  private syncDetailViewAfterDelete(husToDelete: HUData[]): void {
    const huIdsToDeleteSet = new Set(husToDelete.map((hu) => hu.id));
    this.huList = this.huList.filter((hu) => !huIdsToDeleteSet.has(hu.id));
    this.updateHuPagination();
    this.selectedHuIds = this.selectedHuIds.filter((id) => !huIdsToDeleteSet.has(id));

    // Invalidate HuSyncService cache for deleted HUs to avoid stale data appearing
    // in future HUs that may share the same custom id.
    husToDelete.forEach((hu) => this.huSyncService.invalidateHu(hu.id));

    if (this.selectedTestPlan?.user_stories) {
      this.selectedTestPlan.user_stories = this.selectedTestPlan.user_stories.filter((us) => {
        return !husToDelete.some((removedHu) => {
          const sameDbId = removedHu.dbUuid && us.id === removedHu.dbUuid;
          const sameCustomId = us.custom_id && us.custom_id === removedHu.id;
          return sameDbId || sameCustomId;
        });
      });
    }
  }

  onCancelDeleteHU(): void {
    this.isDeleteHuModalOpen = false;
    this.huToDelete = null;
    this.husToDelete = [];
  }

  trackHuById(index: number, hu: HUData): string {
    return hu.dbUuid || `${hu.id}-${index}`;
  }

  updateHuPagination(): void {
    this.huTotalPages = Math.ceil(this.huList.length / this.huItemsPerPage);

    if (this.huCurrentPage > this.huTotalPages && this.huTotalPages > 0) {
      this.huCurrentPage = this.huTotalPages;
    }

    if (this.huTotalPages === 0) {
      this.huCurrentPage = 1;
      this.paginatedHuList = [];
      return;
    }

    const startIndex = (this.huCurrentPage - 1) * this.huItemsPerPage;
    const endIndex = startIndex + this.huItemsPerPage;
    this.paginatedHuList = this.huList.slice(startIndex, endIndex);
  }

  goToHuPage(page: number): void {
    if (page >= 1 && page <= this.huTotalPages) {
      this.huCurrentPage = page;
      this.updateHuPagination();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  nextHuPage(): void {
    this.goToHuPage(this.huCurrentPage + 1);
  }

  previousHuPage(): void {
    this.goToHuPage(this.huCurrentPage - 1);
  }

  getHuPageNumbers(): number[] {
    const pages: number[] = [];
    const maxPagesToShow = 5;

    if (this.huTotalPages <= maxPagesToShow) {
      for (let i = 1; i <= this.huTotalPages; i++) {
        pages.push(i);
      }
    } else {
      if (this.huCurrentPage <= 3) {
        pages.push(1, 2, 3, 4, -1, this.huTotalPages);
      } else if (this.huCurrentPage >= this.huTotalPages - 2) {
        pages.push(1, -1, this.huTotalPages - 3, this.huTotalPages - 2, this.huTotalPages - 1, this.huTotalPages);
      } else {
        pages.push(1, -1, this.huCurrentPage - 1, this.huCurrentPage, this.huCurrentPage + 1, -1, this.huTotalPages);
      }
    }

    return pages;
  }
}
