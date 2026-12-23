import { Injectable, inject } from '@angular/core';
import { lastValueFrom, tap } from 'rxjs';
import { CodeExplorerAgentService } from '@core/ai/code-explorer-agent.service';
import { CriteriaNormalizerService } from '@core/ai/criteria-normalizer.service';
import { applyScenarioOps, type ScenarioEditResult, type ScenarioOp } from '@core/ai/hu-scenario-ops';
import type {
  QaSavedPlan,
  QaScenarioContext,
  QaScenarioDraft,
  QaScenarioWorkbench,
} from '@core/ai/qa-agent/qa-agent.models';
import { ScenarioGenerationService } from '@core/ai/scenario-generation.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { AzureTestPlansService } from '@infrastructure/driven-adapters/integrations/azure-test-plans.service';
import type { ContextSource } from '@domain/models/code-agent.model';
import type { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { TestPlanCreationService } from './test-plan-creation.service';

const AUTO_TECHNIQUE = 'Automática';
const MAX_DRAFTS = 20;

/** Sprint a partir de la ruta de iteración de Azure (último tramo). */
export function sprintOf(iteration: string | undefined): string {
  return (iteration || '').split('\\').filter(Boolean).pop() || '';
}

/**
 * Escenarios y planes para el Agente de QA, con los mismos servicios que "Generar planes de
 * prueba": interpreta criterios, explora el código de la HU, genera, y guarda el plan igual que en
 * manual. Los borradores viven en memoria hasta guardarse.
 */
@Injectable({ providedIn: 'root' })
export class QaScenarioWorkbenchService implements QaScenarioWorkbench {
  private readonly azure = inject(AzureTestPlansService);
  private readonly normalizer = inject(CriteriaNormalizerService);
  private readonly codeExplorer = inject(CodeExplorerAgentService);
  private readonly generation = inject(ScenarioGenerationService);
  private readonly creation = inject(TestPlanCreationService);
  private readonly database = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);

  private readonly drafts = new Map<string, { draft: QaScenarioDraft; hu: HUData }>();
  private sequence = 0;

  async generate(
    input: { huId: number; context: QaScenarioContext; instructions?: string },
    progress: (message: string) => void,
  ): Promise<QaScenarioDraft> {
    progress(`Leyendo la HU ${input.huId}…`);
    const item = await this.azure.getWorkItem(input.huId);
    if (!item.acceptanceCriteria.trim() && !item.description.trim()) {
      throw new Error(`La HU ${input.huId} no tiene descripción ni criterios de aceptación.`);
    }
    progress('Interpretando los criterios de aceptación…');
    const criteria =
      (await this.normalizer.normalize(item.description, item.acceptanceCriteria)) || item.acceptanceCriteria;
    const doubts = this.normalizer.doubts(item.description, item.acceptanceCriteria);

    const contextSource: ContextSource = input.context === 'code' ? 'criteria-code' : 'criteria';
    let codeContext = '';
    if (input.context === 'code') {
      progress('Revisando el código de la HU (PRs y commits vinculados)…');
      const done = await lastValueFrom(
        this.codeExplorer
          .explore({
            target: null,
            workItemId: input.huId,
            mode: contextSource,
            description: item.description,
            acceptanceCriteria: criteria,
            userRequest: input.instructions || '',
          })
          .pipe(tap((event) => event.type !== 'done' && progress(event.message))),
        { defaultValue: null },
      );
      codeContext = done?.type === 'done' ? (done.context || '').trim() : '';
      if (!codeContext)
        throw new Error('No se pudo obtener el contexto del código de la HU. Prueba con "solo criterios".');
    }

    progress('Generando los escenarios…');
    const generated = await this.generation.generate({
      description: item.description,
      acceptanceCriteria: criteria,
      technique: AUTO_TECHNIQUE,
      codeContext,
      contextSource,
      doubts,
      userRequest: input.instructions,
    });

    const hu: HUData = {
      id: String(input.huId),
      title: item.title,
      sprint: sprintOf(item.iteration),
      originalInput: {
        generationMode: 'text',
        description: item.description,
        acceptanceCriteria: criteria,
        selectedTechnique: AUTO_TECHNIQUE,
        userRequest: input.instructions || '',
        codeContext: codeContext || undefined,
        contextSource: codeContext ? contextSource : undefined,
      },
      generatedScope: generated.scope,
      generatedTestCaseTitles: generated.titles,
      detailedTestCases: generated.cases,
      refinementTechnique: AUTO_TECHNIQUE,
      refinementContext: '',
    };
    const draft: QaScenarioDraft = {
      id: `B${++this.sequence}`,
      huId: hu.id,
      huTitle: hu.title,
      sprint: hu.sprint,
      context: input.context,
      cases: generated.cases,
      coverageGap: generated.coverageGap,
    };
    this.drafts.set(draft.id, { draft, hu });
    if (this.drafts.size > MAX_DRAFTS) this.drafts.delete(this.drafts.keys().next().value!);
    return draft;
  }

  draft(id: string): QaScenarioDraft | undefined {
    return this.drafts.get(id)?.draft;
  }

  editDraft(id: string, ops: ScenarioOp[]): ScenarioEditResult {
    const entry = this.drafts.get(id);
    if (!entry)
      return { cases: [], changes: [], errors: [`No existe el borrador ${id}. Genera de nuevo los escenarios.`] };
    const result = applyScenarioOps(entry.draft.cases, ops);
    if (!result.errors.length) {
      entry.draft = { ...entry.draft, cases: result.cases };
      entry.hu = { ...entry.hu, detailedTestCases: result.cases };
    }
    return result;
  }

  async saveToPlan(input: { draftIds: string[]; planId?: string; title?: string }): Promise<QaSavedPlan> {
    const stories = input.draftIds.map((id) => {
      const entry = this.drafts.get(id);
      if (!entry) throw new Error(`No existe el borrador ${id}. Genera de nuevo los escenarios.`);
      return entry.hu;
    });
    const ids = stories.map((hu) => hu.id);
    if (!input.planId) {
      const draft = await this.creation.newDraft(stories, input.title);
      const planId = await this.creation.create(draft);
      if (!planId) throw new Error('No se pudo guardar el plan de pruebas.');
      input.draftIds.forEach((id) => this.drafts.delete(id));
      return { planId, title: draft.title, created: true, userStories: ids };
    }
    const plan = await this.loadPlan(input.planId);
    const current = this.mapper.mapDbTestPlanToHUList(plan);
    const repeated = ids.filter((id) => current.some((hu) => hu.id === id));
    if (repeated.length) {
      throw new Error(`La HU ${repeated.join(', ')} ya está en el plan: edita sus escenarios con edit_plan_scenarios.`);
    }
    await this.creation.update(input.planId, {
      title: input.title?.trim() || plan.title,
      cellName: plan.cell_name || '',
      repositoryLink: plan.repository_link || '',
      outOfScope: plan.out_of_scope || '',
      strategy: plan.strategy || '',
      limitations: plan.limitations || '',
      assumptions: plan.assumptions || '',
      team: plan.team || '',
      userStories: [...current, ...stories],
    });
    input.draftIds.forEach((id) => this.drafts.delete(id));
    return { planId: input.planId, title: input.title?.trim() || plan.title, created: false, userStories: ids };
  }

  async planScenarios(planId: string, huId: string): Promise<{ huTitle: string; cases: DetailedTestCase[] }> {
    const hu = await this.findHu(planId, huId);
    return { huTitle: hu.title, cases: hu.detailedTestCases || [] };
  }

  async editPlanScenarios(
    planId: string,
    huId: string,
    ops: ScenarioOp[],
    dryRun = false,
  ): Promise<ScenarioEditResult> {
    const hu = await this.findHu(planId, huId);
    const result = applyScenarioOps(hu.detailedTestCases || [], ops);
    if (result.errors.length) throw new Error(result.errors.join(' '));
    if (!dryRun) await this.database.saveHuScenariosTransactional(hu.dbUuid!, result.cases);
    return result;
  }

  async removeUserStory(planId: string, huId: string): Promise<void> {
    const plan = await this.loadPlan(planId);
    const current = this.mapper.mapDbTestPlanToHUList(plan);
    const target = this.match(current, huId);
    if (current.length === 1) throw new Error('Es la única HU del plan: un plan no puede quedar sin HU.');
    await this.creation.update(planId, {
      title: plan.title,
      cellName: plan.cell_name || '',
      repositoryLink: plan.repository_link || '',
      outOfScope: plan.out_of_scope || '',
      strategy: plan.strategy || '',
      limitations: plan.limitations || '',
      assumptions: plan.assumptions || '',
      team: plan.team || '',
      userStories: current.filter((hu) => hu !== target),
    });
  }

  private async loadPlan(planId: string) {
    const plan = await this.database.getTestPlanById(planId);
    if (!plan) throw new Error(`No existe el plan ${planId}.`);
    return plan;
  }

  private async findHu(planId: string, huId: string): Promise<HUData> {
    const hu = this.match(this.mapper.mapDbTestPlanToHUList(await this.loadPlan(planId)), huId);
    if (!hu.dbUuid) throw new Error(`La HU ${huId} no tiene id en la base de datos.`);
    return hu;
  }

  private match(list: HUData[], huId: string): HUData {
    const key = huId.trim();
    const hu = list.find((x) => x.id === key || x.dbUuid === key);
    if (!hu) throw new Error(`La HU ${huId} no está en el plan. HU del plan: ${list.map((x) => x.id).join(', ')}.`);
    return hu;
  }
}
