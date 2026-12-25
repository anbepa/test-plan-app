import { Injectable, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { TestPlanGateway } from '@domain/models/test-plan/gateway/test-plan.gateway';
import {
  UserStoryGateway,
  UserStoryRecord,
  UserStoryTestCaseRecord,
} from '@domain/models/user-story/gateway/user-story.gateway';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { sortCasesAndSteps } from '@domain/usecases/data/plan-sorting';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { logError } from '@shared/utils/log-error';

/** HU abierta en el editor: la carga de la base de datos y la guarda con todos sus casos. */
@Injectable()
export class RefinerStore {
  private readonly database = inject(DatabaseService);
  private readonly userStories = inject(UserStoryGateway);
  private readonly testPlans = inject(TestPlanGateway);
  private readonly toast = inject(ToastService);
  private readonly huSync = inject(HuSyncService);

  readonly hu = signal<HUData | null>(null);
  readonly cases = computed(() => this.hu()?.detailedTestCases ?? []);
  readonly testPlanId = signal('');
  readonly isLoading = signal(true);
  readonly isSaving = signal(false);

  /** Id de la HU en la base de datos; `null` si todavía no se ha guardado. */
  private storyId: string | null = null;
  private cellName = '';

  /** Id con el que se puede guardar un solo caso; sin él hay que guardar la HU completa. */
  get savedStoryId(): string | null {
    const id = this.storyId || this.hu()?.dbUuid;
    return id && id.length > 20 ? id : null;
  }

  async open(hu: HUData, testPlanId: string): Promise<void> {
    this.hu.set(hu);
    this.testPlanId.set(testPlanId);
    this.isLoading.set(true);
    try {
      await Promise.all([this.loadStory(), this.loadCellName()]);
    } catch (error) {
      logError('Error al cargar la HU en el editor', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  setCases(cases: DetailedTestCase[]): void {
    this.patchHu({ detailedTestCases: cases });
  }

  /** Guarda la HU con estos casos; si la HU no existe en la base de datos, la crea. */
  async saveAll(cases: DetailedTestCase[]): Promise<boolean> {
    if (!this.hu() || !this.testPlanId()) return false;
    this.setCases(cases.map(normalizeCase));
    this.isSaving.set(true);
    try {
      const saved = await this.readStory();
      if (saved) this.setCases(withSavedIds(this.cases(), saved.test_cases));
      const storyId = await this.saveStory();
      await this.database.smartUpdateUserStoryTestCases(storyId, this.cases());
      // Se releen para que los casos nuevos queden con su id.
      await this.loadStory();
      this.huSync.publishHuUpdate(this.hu()!, this.testPlanId(), 'refiner');
      return true;
    } catch (error) {
      logError('Error al guardar la HU', error);
      this.toast.error('Error al guardar los cambios en la base de datos');
      return false;
    } finally {
      this.isSaving.set(false);
    }
  }

  private async loadStory(): Promise<void> {
    const story = await this.readStory();
    if (story) this.setCases(sortCasesAndSteps(story.test_cases ?? []).map(toCase));
  }

  /** Lee la HU guardada y actualiza sus datos en pantalla. `null` si todavía no existe. */
  private async readStory(): Promise<UserStoryRecord | null> {
    const hu = this.hu();
    if (!hu || !this.testPlanId()) return null;
    const story = await this.userStories.findWithTestCases(
      hu.dbUuid ? { id: hu.dbUuid } : { testPlanId: this.testPlanId(), customId: hu.id },
    );
    this.storyId = story?.id ?? null;
    if (!story) return null;
    this.patchHu(savedData(story, hu));
    return story;
  }

  /** Crea la HU o actualiza sus datos, y devuelve su id. */
  private async saveStory(): Promise<string> {
    const hu = this.hu()!;
    const technique = hu.refinementTechnique || hu.originalInput?.selectedTechnique;
    const data = {
      custom_id: hu.id,
      title: hu.title,
      sprint: hu.sprint,
      description: hu.originalInput?.description,
      acceptance_criteria: hu.originalInput?.acceptanceCriteria,
      refinement_technique: technique,
      refinement_context: hu.refinementContext,
    };
    if (!this.storyId) {
      const created = await this.userStories.create({
        ...fillWith('', data),
        test_plan_id: this.testPlanId(),
        generation_mode: hu.originalInput?.generationMode || 'text',
      });
      if (!created) throw new Error('No se pudo crear la HU en la base de datos');
      this.storyId = created;
      this.patchHu({ dbUuid: created });
      return created;
    }
    await this.userStories.updateMetadata(this.storyId, fillWith(null, data));
    // Un fallo al guardar la célula no bloquea el guardado de la HU.
    if (this.cellName) await this.testPlans.setCellName(this.testPlanId(), this.cellName).catch(() => undefined);
    return this.storyId;
  }

  private async loadCellName(): Promise<void> {
    if (!this.testPlanId()) return;
    this.cellName = (await this.testPlans.getCellName(this.testPlanId()).catch(() => null)) || '';
  }

  private patchHu(change: Partial<HUData>): void {
    this.hu.update((hu) => hu && { ...hu, ...change });
  }
}

/** Datos de la HU guardada; lo que esté vacío en la base de datos se queda como estaba. */
function savedData(story: UserStoryRecord, hu: HUData): Partial<HUData> {
  return {
    dbUuid: story.id,
    id: story.custom_id || hu.id,
    title: story.title || hu.title,
    sprint: story.sprint || hu.sprint,
    refinementTechnique: story.refinement_technique || hu.refinementTechnique,
    refinementContext: story.refinement_context || hu.refinementContext,
    originalInput: {
      ...hu.originalInput,
      description: story.description ?? hu.originalInput?.description,
      acceptanceCriteria: story.acceptance_criteria ?? hu.originalInput?.acceptanceCriteria,
    },
  };
}

/** Los datos vacíos se guardan como `empty` (texto vacío al crear, nulo al actualizar). */
function fillWith<E extends string | null, T extends object>(empty: E, data: T): { [K in keyof T]: string | E } {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value || empty])) as {
    [K in keyof T]: string | E;
  };
}

function toCase(record: UserStoryTestCaseRecord): DetailedTestCase {
  return {
    dbId: record.id,
    position: record.position ?? undefined,
    title: record.title || 'Sin título',
    preconditions: record.preconditions || '',
    steps: record.test_case_steps.map((step, index) => ({
      dbId: step.id,
      numero_paso: step.step_number ?? index + 1,
      accion: step.action || '',
    })),
    expectedResults: record.expected_results || '',
  };
}

function normalizeCase(tc: DetailedTestCase, index: number): DetailedTestCase {
  return {
    ...tc,
    title: (tc.title || '').trim() || `Caso de prueba ${index + 1}`,
    preconditions: (tc.preconditions || '').trim(),
    expectedResults: (tc.expectedResults || '').trim(),
    position: index + 1,
    steps: (tc.steps || []).map((step, i) => ({
      ...step,
      numero_paso: i + 1,
      accion: (step.accion || '').trim() || `Paso ${i + 1}`,
    })),
  };
}

/** Casos que llegaron sin id: toman el del caso guardado en su mismo lugar, si ningún otro lo usa. */
function withSavedIds(cases: DetailedTestCase[], records: UserStoryTestCaseRecord[]): DetailedTestCase[] {
  const saved = sortCasesAndSteps(records ?? []);
  const used = new Set(cases.map((tc) => tc.dbId));
  return cases.map((tc, index) => {
    const record = saved[index];
    if (tc.dbId || !record || used.has(record.id)) return tc;
    const steps = tc.steps.map((step, i) => ({ ...step, dbId: step.dbId || record.test_case_steps[i]?.id }));
    return { ...tc, dbId: record.id, steps };
  });
}
