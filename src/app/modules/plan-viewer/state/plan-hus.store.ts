import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { DbUserStoryWithRelations } from '@domain/models/database.model';
import { HUData } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { logError } from '@shared/utils/log-error';
import { pageNumbers } from '../plan-list.utils';
import { PlanListStore } from './plan-list.store';
import { PlanSectionsStore } from './plan-sections.store';

const PAGE_SIZE = 5;
const NO_PLAN = 'No hay un plan de pruebas seleccionado.';

/** Historias de usuario del plan abierto: paginación, selección, navegación a sus escenarios y eliminación. */
@Injectable()
export class PlanHusStore {
  private readonly router = inject(Router);
  private readonly databaseService = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly huSyncService = inject(HuSyncService);
  private readonly toastService = inject(ToastService);
  private readonly list = inject(PlanListStore);
  private readonly plan = inject(PlanSectionsStore);

  readonly totalPages = computed(() => Math.ceil(this.plan.huList().length / PAGE_SIZE));
  /** Al quedar menos HU se conserva la página, o la última que exista. */
  readonly currentPage = linkedSignal<number, number>({
    source: this.totalPages,
    computation: (total, previous) => Math.max(1, Math.min(previous?.value ?? 1, total)),
  });
  readonly pageNumbers = computed(() => pageNumbers(this.totalPages(), this.currentPage()));
  readonly firstVisible = computed(() => (this.currentPage() - 1) * PAGE_SIZE);
  readonly lastVisible = computed(() => Math.min(this.currentPage() * PAGE_SIZE, this.plan.huList().length));
  readonly paginatedHuList = computed(() => this.plan.huList().slice(this.firstVisible(), this.lastVisible()));

  readonly selectedHuIds = signal<string[]>([]);
  private readonly visibleIds = computed(() => this.paginatedHuList().map((hu) => hu.id));
  readonly allVisibleSelected = computed(
    () => this.visibleIds().length > 0 && this.visibleIds().every((id) => this.selectedHuIds().includes(id)),
  );

  /** HU que se van a borrar cuando el usuario confirme. */
  readonly husToDelete = signal<HUData[]>([]);
  readonly isDeleteModalOpen = signal(false);
  readonly deleteModalMessage = signal('');

  /** Muestra las HU de un plan recién leído, desde la primera página. */
  show(huList: HUData[]): void {
    this.plan.huList.set(huList);
    this.currentPage.set(1);
    this.selectedHuIds.set([]);
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages()) return;
    this.currentPage.set(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  techniqueOf(hu: HUData): string {
    return hu.originalInput?.selectedTechnique || 'N/A';
  }

  trackHuById(index: number, hu: HUData): string {
    return hu.dbUuid || `${hu.id}-${index}`;
  }

  isHuSelected(hu: HUData): boolean {
    return this.selectedHuIds().includes(hu.id);
  }

  onHuSelectionChange({ id }: HUData, checked: boolean): void {
    this.selectedHuIds.update((selected) => {
      const others = selected.filter((selectedId) => selectedId !== id);
      return checked ? [...others, id] : others;
    });
  }

  onToggleSelectAllVisible(checked: boolean): void {
    const visible = this.visibleIds();
    this.selectedHuIds.update((selected) =>
      checked ? [...new Set([...selected, ...visible])] : selected.filter((id) => !visible.includes(id)),
    );
  }

  async openHUScenarios(hu: HUData, event?: Event): Promise<void> {
    event?.stopPropagation();
    const testPlanId = this.list.selectedTestPlan()?.id;
    if (!testPlanId) {
      this.toastService.warning(NO_PLAN);
      return;
    }
    const loadedHu = await this.withTestCases(hu);
    this.router.navigate(['/viewer/hu-scenarios'], {
      queryParams: { huId: loadedHu.dbUuid || loadedHu.id, testPlanId },
      state: { hu: loadedHu, testPlanId, testPlanTitle: this.plan.title() },
    });
  }

  /** En la lista las HU llegan sin sus casos (solo el total): se leen antes de abrirlas. */
  private async withTestCases(hu: HUData): Promise<HUData> {
    if (hu.detailedTestCases?.length || !hu.testCasesCount) return hu;
    this.list.isLoading.set(true);
    try {
      const story = await this.databaseService.getUserStoryWithTestCases(hu.dbUuid || '');
      return (story && this.mapper.mapDbTestPlanToHUList({ user_stories: [story] })[0]) || hu;
    } finally {
      this.list.isLoading.set(false);
    }
  }

  /** Abre el generador para agregar una HU a este plan. */
  addNewHU(): void {
    const plan = this.list.selectedTestPlan();
    if (!plan?.id) {
      this.toastService.warning(NO_PLAN);
      return;
    }
    const sections = this.plan.sections();
    const huList = this.plan.huList();
    this.router.navigate(['/generator'], {
      state: {
        appendToTestPlanId: plan.id,
        testPlanTitle: this.plan.title(),
        repositoryLink: sections.repository_link,
        outOfScopeContent: sections.out_of_scope,
        strategyContent: sections.strategy,
        limitationsContent: sections.limitations,
        assumptionsContent: sections.assumptions,
        teamContent: sections.team,
        cellName: plan.cell_name || '',
        initialSprint: huList[huList.length - 1]?.sprint || '',
        huList,
      },
    });
  }

  requestDeleteSelected(): void {
    const selected = this.plan.huList().filter((hu) => this.isHuSelected(hu));
    if (!selected.length) {
      this.toastService.warning('Selecciona al menos una HU para borrar');
      return;
    }
    const target =
      selected.length === 1
        ? `la HU "${selected[0].id}: ${selected[0].title}"`
        : `${selected.length} HUs seleccionadas`;
    this.husToDelete.set(selected);
    this.deleteModalMessage.set(`¿Deseas borrar ${target}?\n\nEsta acción eliminará también sus casos y pasos.`);
    this.isDeleteModalOpen.set(true);
  }

  closeDeleteModal(): void {
    this.isDeleteModalOpen.set(false);
    this.husToDelete.set([]);
  }

  async onConfirmDelete(): Promise<void> {
    const planId = this.list.selectedTestPlan()?.id;
    const hus = this.husToDelete();
    if (!planId || !hus.length) return;
    this.closeDeleteModal();

    // Se quitan de la vista mientras se guarda; si falla se vuelve a lo anterior.
    const undo = this.hideHus(hus);
    const one = hus.length === 1;
    const loadingToastId = this.toastService.loading(
      one ? 'Borrando HU y sincronizando cambios...' : 'Borrando HUs y sincronizando cambios...',
    );
    try {
      await this.plan.save();
      // Recargar header desde BD para que sprint/contadores sean exactos
      await this.list.refreshPlanHeader(planId);
      this.toastService.update(loadingToastId, {
        type: 'success',
        message: one ? `HU "${hus[0].id}" borrada correctamente` : `${hus.length} HUs borradas correctamente`,
        duration: 4000,
      });
    } catch (error) {
      logError('Error al borrar HU', error);
      undo();
      await this.list.refreshPlanHeader(planId).catch(() => {});
      this.toastService.update(loadingToastId, {
        type: 'error',
        message: one ? 'No se pudo borrar la HU en base de datos' : 'No se pudieron borrar las HUs en base de datos',
        duration: 5000,
      });
    }
  }

  /** Quita las HU de la vista y devuelve cómo deshacerlo. */
  private hideHus(hus: HUData[]): () => void {
    const huList = this.plan.huList();
    const selectedHuIds = this.selectedHuIds();
    const userStories = this.list.selectedTestPlan()?.user_stories;
    const ids = new Set(hus.map((hu) => hu.id));

    this.plan.huList.set(huList.filter((hu) => !ids.has(hu.id)));
    this.selectedHuIds.set(selectedHuIds.filter((id) => !ids.has(id)));
    this.setUserStories(userStories?.filter((story) => !hus.some((hu) => isSameStory(hu, story))));
    // Otra HU podría reutilizar el mismo número: no debe heredar los datos de la borrada.
    hus.forEach((hu) => this.huSyncService.invalidateHu(hu.id));

    return () => {
      this.plan.huList.set(huList);
      this.selectedHuIds.set(selectedHuIds);
      this.setUserStories(userStories);
    };
  }

  private setUserStories(user_stories: DbUserStoryWithRelations[] | undefined): void {
    this.list.selectedTestPlan.update((plan) => plan && { ...plan, user_stories });
  }
}

function isSameStory(hu: HUData, story: DbUserStoryWithRelations): boolean {
  return (!!hu.dbUuid && story.id === hu.dbUuid) || (!!story.custom_id && story.custom_id === hu.id);
}
