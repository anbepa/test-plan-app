import { Injectable, computed, inject, signal } from '@angular/core';
import { DbTestPlan, DbUserStoryWithRelations } from '@domain/models/database.model';
import { HUData } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { PlanListStore } from './plan-list.store';

/** Contenido del plan abierto (secciones e historias de usuario) y su guardado. */
@Injectable()
export class PlanSectionsStore {
  private readonly databaseService = inject(DatabaseService);
  private readonly list = inject(PlanListStore);

  readonly huList = signal<HUData[]>([]);
  readonly title = computed(() => this.list.selectedTestPlan()?.title || '');
  /** Textos de las secciones, como se guardan en la BD. */
  readonly sections = computed(() => {
    const plan = this.list.selectedTestPlan();
    return {
      repository_link: plan?.repository_link || '',
      out_of_scope: plan?.out_of_scope || '',
      strategy: plan?.strategy || '',
      limitations: plan?.limitations || '',
      assumptions: plan?.assumptions || '',
      team: plan?.team || '',
    } satisfies Partial<DbTestPlan>;
  });

  private savePromise: Promise<void> | null = null;
  private saveQueued = false;

  /** Guarda el plan abierto; si ya hay un guardado en curso, encola uno más con lo último. */
  save(): Promise<void> {
    this.saveQueued = true;
    this.savePromise ??= this.saveQueue().finally(() => (this.savePromise = null));
    return this.savePromise;
  }

  private async saveQueue(): Promise<void> {
    try {
      do {
        this.saveQueued = false;
        await this.saveInDatabase();
      } while (this.saveQueued);
    } finally {
      this.saveQueued = false;
    }
  }

  private async saveInDatabase(): Promise<void> {
    const planId = this.list.selectedTestPlan()?.id;
    if (!planId) return;
    await this.databaseService.smartUpdateTestPlan(
      planId,
      { title: this.title(), ...this.sections() },
      this.huList().map((hu, index) => toDbUserStory(hu, planId, index)),
    );
  }
}

function toDbUserStory(hu: HUData, planId: string, position: number): DbUserStoryWithRelations {
  return {
    test_plan_id: planId,
    id: hu.dbUuid, // Pasar el ID de BD si existe para que smartUpdate lo reconozca
    custom_id: hu.id,
    title: hu.title,
    description: hu.originalInput.description || '',
    acceptance_criteria: hu.originalInput.acceptanceCriteria || '',
    generated_scope: hu.generatedScope || '',
    generated_test_case_titles: hu.generatedTestCaseTitles || '',
    generation_mode: hu.originalInput.generationMode || 'text',
    sprint: hu.sprint || '',
    refinement_technique: hu.refinementTechnique,
    refinement_context: hu.refinementContext,
    position,
    test_cases: (hu.detailedTestCases || []).map((tc, index) => ({
      user_story_id: '',
      title: tc.title,
      preconditions: tc.preconditions || '',
      expected_results: tc.expectedResults || '',
      position: index + 1,
      test_case_steps: tc.steps
        .filter((step) => step.accion && step.accion.trim() !== '')
        .map((step, stepIndex) => ({ test_case_id: '', step_number: stepIndex + 1, action: step.accion })),
    })),
    images: [],
  } as DbUserStoryWithRelations;
}
