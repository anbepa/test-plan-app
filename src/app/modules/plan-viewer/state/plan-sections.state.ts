import { inject } from '@angular/core';
import { DbTestPlan, DbUserStoryWithRelations } from '@domain/usecases/data/database.service';
import { HUData } from '@domain/models/hu-data.model';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';

import { PlanListState } from './plan-list.state';

/** Secciones del plan abierto (alcance, estrategia, supuestos…): contenido y guardado. */
export abstract class PlanSectionsState extends PlanListState {
  protected mapper = inject(TestPlanMapperService);

  testPlanTitle: string = '';
  repositoryLink: string = '';
  outOfScopeContent: string = '';
  strategyContent: string = '';
  limitationsContent: string = '';
  assumptionsContent: string = '';
  teamContent: string = '';

  huList: HUData[] = [];

  private savePromise: Promise<void> | null = null;
  private saveQueued = false;

  // === GUARDAR EN BD ===

  private async performDatabaseSave(): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      return;
    }

    const testPlanData: DbTestPlan = {
      title: this.testPlanTitle,
      repository_link: this.repositoryLink,
      out_of_scope: this.outOfScopeContent,
      strategy: this.strategyContent,
      limitations: this.limitationsContent,
      assumptions: this.assumptionsContent,
      team: this.teamContent,
    };

    const userStories: DbUserStoryWithRelations[] = this.huList.map((hu, index) => ({
      test_plan_id: this.selectedTestPlan!.id!,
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
      position: index,
      test_cases: (hu.detailedTestCases || []).map((tc, tcIndex) => ({
        user_story_id: '',
        title: tc.title,
        preconditions: tc.preconditions || '',
        expected_results: tc.expectedResults || '',
        position: tcIndex + 1,
        test_case_steps: tc.steps
          .filter((step) => step.accion && step.accion.trim() !== '')
          .map((step, stepIndex) => ({
            test_case_id: '',
            step_number: stepIndex + 1,
            action: step.accion,
          })),
      })),
      images: [],
    }));

    await this.databaseService.smartUpdateTestPlan(this.selectedTestPlan.id, testPlanData, userStories);
  }

  /** Guarda el plan abierto; si ya hay un guardado en curso, encola uno más con lo último. */
  protected async savePlanToDatabase(): Promise<void> {
    this.saveQueued = true;

    if (this.savePromise) {
      return this.savePromise;
    }

    this.savePromise = (async () => {
      try {
        do {
          this.saveQueued = false;
          await this.performDatabaseSave();
        } while (this.saveQueued);
      } finally {
        this.savePromise = null;
        this.saveQueued = false;
      }
    })();

    return this.savePromise;
  }
}
