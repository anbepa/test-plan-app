import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ToastService } from '@core/services/toast.service';
import { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { UserStoryGateway } from '@domain/models/user-story/gateway/user-story.gateway';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { sortCasesAndSteps } from '@domain/usecases/data/plan-sorting';
import { MappableUserStory, TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';
import { filledSteps } from '@shared/utils/test-case-steps';
import { Subscription } from 'rxjs';

/** HU abierta con sus escenarios: carga, guardado y aviso a las demás pantallas. */
@Injectable()
export class ScenariosStore {
  private readonly toast = inject(ToastService);
  private readonly huSync = inject(HuSyncService);
  private readonly database = inject(DatabaseService);
  private readonly userStories = inject(UserStoryGateway);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly destroyRef = inject(DestroyRef);

  readonly hu = signal<HUData | null>(null);
  readonly cases = computed(() => this.hu()?.detailedTestCases ?? []);
  readonly testPlanId = signal('');
  readonly testPlanTitle = signal('');
  readonly isLoading = signal(false);
  private updates: Subscription | undefined;

  /** Id de la HU en la base de datos: su UUID o el propio id si es uno. */
  readonly storyId = computed(() => {
    const hu = this.hu();
    return hu?.dbUuid || (hu && hu.id.length > 20 ? hu.id : null);
  });

  /** Abre la HU que envía la pantalla anterior; solo consulta los casos si no los trae. */
  async open(hu: HUData, testPlanId: string, testPlanTitle: string): Promise<void> {
    this.testPlanId.set(testPlanId);
    this.testPlanTitle.set(testPlanTitle);
    const latest = this.huSync.getLatestHu(hu.id);
    const sameRecord = latest?.dbUuid && latest.dbUuid === hu.dbUuid;
    const current = sameRecord ? latest : hu;
    const hasCases = !!hu.detailedTestCases?.length;
    this.hu.set(hasCases ? current : { ...current, detailedTestCases: [] });
    this.watchUpdates(hu.id);
    if (!hasCases) await this.loadCases();
  }

  /** Recupera la HU por su id al recargar la página. Devuelve `false` si no se pudo. */
  async openFromDatabase(dbUuid: string, testPlanId: string): Promise<boolean> {
    this.testPlanId.set(testPlanId);
    this.isLoading.set(true);
    try {
      const story = await this.database.getUserStoryWithTestCases(dbUuid);
      if (!story) {
        this.toast.warning('No se encontró la HU en la base de datos');
        return false;
      }
      if (testPlanId && !this.testPlanTitle()) {
        const header = await this.database.getTestPlanHeaderById(testPlanId).catch(() => null);
        this.testPlanTitle.set(header?.title || '');
      }
      const hu = this.toHu(story);
      this.hu.set(hu);
      this.watchUpdates(hu.id);
      return true;
    } catch (error) {
      logError('Error al recuperar la HU desde la base de datos', error);
      this.toast.error('Error al recuperar la HU desde la base de datos');
      return false;
    } finally {
      this.isLoading.set(false);
    }
  }

  private async loadCases(): Promise<void> {
    const { dbUuid, id } = this.hu()!;
    const testPlanId = this.testPlanId();
    if (!dbUuid && !testPlanId) return;
    this.isLoading.set(true);
    try {
      const story = await this.userStories.findWithTestCases(dbUuid ? { id: dbUuid } : { testPlanId, customId: id });
      // El UUID real hace falta para guardar después.
      if (story) this.patchHu({ detailedTestCases: this.toHu(story).detailedTestCases, dbUuid: story.id || dbUuid });
    } catch (error) {
      logError('Error al cargar los escenarios', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  /** Recibe los cambios que otras pantallas hagan a esta HU desde que se abrió. */
  private watchUpdates(huId: string): void {
    const openedAt = Date.now();
    this.updates?.unsubscribe();
    this.updates = this.huSync
      .watchHuWithTimestamp(huId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ hu, updatedAt }) => {
        if (updatedAt >= openedAt) this.hu.set(hu);
      });
  }

  private toHu(story: MappableUserStory): HUData {
    const sorted = { ...story, test_cases: sortCasesAndSteps(story.test_cases ?? []) };
    return this.mapper.mapDbTestPlanToHUList({ user_stories: [sorted] })[0];
  }

  private patchHu(change: Partial<HUData>): void {
    this.hu.update((hu) => hu && { ...hu, ...change });
  }

  /**
   * Guarda la matriz completa (y otros datos de la HU en `change`). Se ve de una vez y,
   * si la base de datos falla, vuelve a quedar como estaba.
   */
  async saveAll(cases: DetailedTestCase[], message: string, change: Partial<HUData> = {}): Promise<boolean> {
    const previous = this.hu();
    const storyId = this.requireStoryId();
    if (!storyId) return false;
    this.patchHu({ ...change, detailedTestCases: cases });
    try {
      await this.database.saveHuScenariosTransactional(storyId, cases);
      this.toast.success(message);
      // Se releen para tener los ids reales: con ellos la ejecución reconoce cada caso.
      const story = await this.database.getUserStoryWithTestCases(storyId);
      this.patchHu({
        detailedTestCases: story
          ? this.toHu(story).detailedTestCases
          : cases.map((tc) => ({ ...tc, steps: filledSteps(tc.steps) })),
      });
      this.publish();
      return true;
    } catch (error) {
      logError('Error al guardar los escenarios', error);
      this.toast.error(`No se pudo guardar: ${describeError(error, 'Error de base de datos')}`);
      this.hu.set(previous);
      return false;
    }
  }

  /** Guarda un solo caso. `index` es su lugar en la matriz; uno nuevo va de último. */
  async saveCase(index: number, testCase: DetailedTestCase): Promise<void> {
    const storyId = this.requireStoryId();
    if (!storyId) return;
    this.setCase(index, testCase);
    try {
      const saved = await this.database.saveSingleTestCase(storyId, testCase);
      this.setCase(index, { ...saved, steps: filledSteps(saved.steps) });
      this.toast.success('Escenario guardado correctamente');
      this.publish();
    } catch (error) {
      logError('Error al guardar el escenario', error);
      this.toast.error('Error al guardar el escenario');
    }
  }

  private setCase(index: number, testCase: DetailedTestCase): void {
    const cases = [...this.cases()];
    cases[index] = testCase;
    this.patchHu({ detailedTestCases: cases });
  }

  private requireStoryId(): string | null {
    const storyId = this.storyId();
    if (!storyId) this.toast.error('Error de sistema: ID de HU no válido para guardado');
    return storyId;
  }

  private publish(): void {
    this.huSync.publishHuUpdate(this.hu()!, this.testPlanId(), 'viewer');
  }
}
