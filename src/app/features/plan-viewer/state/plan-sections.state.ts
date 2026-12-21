import { compactStaticSectionText, isAiEnhanceableSection } from '@shared/utils/static-section-text';
import { inject } from '@angular/core';
import { DbTestPlan, DbUserStoryWithRelations } from '@core/database/database.service';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { HUData } from '@shared/models/hu-data.model';
import { TestPlanMapperService } from '@core/database/test-plan-mapper.service';
import { catchError, finalize, tap, of } from 'rxjs';
import { StaticSectionName } from '@shared/models/general-sections.model';

import { PlanListState } from './plan-list.state';

/** Secciones del plan abierto (alcance, estrategia, supuestos…): edición, mejora con IA y guardado automático. */
export abstract class PlanSectionsState extends PlanListState {
  protected aiService = inject(AiUnifiedService);
  protected mapper = inject(TestPlanMapperService);

  testPlanTitle: string = '';
  repositoryLink: string = '';
  outOfScopeContent: string = '';
  strategyContent: string = '';
  limitationsContent: string = '';
  assumptionsContent: string = '';
  teamContent: string = '';

  loadingRepositoryLinkAI: boolean = false;
  loadingOutOfScopeAI: boolean = false;
  loadingStrategyAI: boolean = false;
  loadingLimitationsAI: boolean = false;
  loadingAssumptionsAI: boolean = false;
  loadingTeamAI: boolean = false;

  errorRepositoryLinkAI: string | null = null;
  errorOutOfScopeAI: string | null = null;
  errorStrategyAI: string | null = null;
  errorLimitationsAI: string | null = null;
  errorAssumptionsAI: string | null = null;
  errorTeamAI: string | null = null;

  huList: HUData[] = [];

  protected autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private autoSavePromise: Promise<void> | null = null;
  private autoSaveQueued = false;

  private metadataChanged = false;
  protected structureChanged = false;

  // === EDICIÓN DE SECCIONES ESTÁTICAS ===

  handleSectionChange(event: { section: StaticSectionName; content: string }): void {
    switch (event.section) {
      case 'repositoryLink':
        this.repositoryLink = event.content;
        break;
      case 'outOfScope':
        this.outOfScopeContent = event.content;
        break;
      case 'strategy':
        this.strategyContent = event.content;
        break;
      case 'limitations':
        this.limitationsContent = event.content;
        break;
      case 'assumptions':
        this.assumptionsContent = event.content;
        break;
      case 'team':
        this.teamContent = event.content;
        break;
    }
    this.metadataChanged = true;
    this.autoSaveToDatabase();

    this.cdr.detectChanges();
  }

  regenerateStaticSectionWithAI(section: StaticSectionName): void {
    if (!this.selectedTestPlan || this.huList.length === 0) {
      this.toastService.warning('No hay un test plan seleccionado o no hay HUs para proporcionar contexto');
      return;
    }

    // Mapeo de nombres de secciones a nombres amigables
    const sectionNameMap: Record<StaticSectionName, string> = {
      repositoryLink: 'Repositorio Pruebas VSTS',
      outOfScope: 'Fuera del Alcance',
      strategy: 'Estrategia',
      limitations: 'Limitaciones',
      assumptions: 'Supuestos',
      team: 'Equipo de Trabajo',
    };

    // Obtener el contenido existente de la sección
    const existingContentMap: Record<StaticSectionName, string> = {
      repositoryLink: this.repositoryLink,
      outOfScope: this.outOfScopeContent,
      strategy: this.strategyContent,
      limitations: this.limitationsContent,
      assumptions: this.assumptionsContent,
      team: this.teamContent,
    };

    const existingContent = existingContentMap[section] || '';
    const sectionName = sectionNameMap[section];
    // Repositorio y Equipo son datos del equipo (Configuración): la IA solo podría inventarlos.
    if (!isAiEnhanceableSection(sectionName)) return;

    // Crear contexto consolidado de HUs + escenarios para IA
    const huSummary = this.mapper.getHuSummaryForAI(this.huList);

    // Mapeo de propiedades de loading y error
    const loadingMap: Record<StaticSectionName, string> = {
      repositoryLink: 'loadingRepositoryLinkAI',
      outOfScope: 'loadingOutOfScopeAI',
      strategy: 'loadingStrategyAI',
      limitations: 'loadingLimitationsAI',
      assumptions: 'loadingAssumptionsAI',
      team: 'loadingTeamAI',
    };

    const errorMap: Record<StaticSectionName, string> = {
      repositoryLink: 'errorRepositoryLinkAI',
      outOfScope: 'errorOutOfScopeAI',
      strategy: 'errorStrategyAI',
      limitations: 'errorLimitationsAI',
      assumptions: 'errorAssumptionsAI',
      team: 'errorTeamAI',
    };

    // Activar loading
    (this as any)[loadingMap[section]] = true;
    (this as any)[errorMap[section]] = null;
    this.cdr.detectChanges();

    this.aiService
      .generateEnhancedStaticSectionContent(sectionName, existingContent, huSummary, this.huList.length)
      .pipe(
        tap((enhancedContent) => {
          if (!enhancedContent || enhancedContent.trim() === '') {
            this.toastService.info(
              `La sección "${sectionName}" ya está completa. No se sugirieron mejoras adicionales`,
            );
            return;
          }

          // Reemplazar por completo el contenido de la sección con salida compacta
          const newContent = this.compactStaticSectionContent(enhancedContent);

          // Actualizar el contenido de la sección
          switch (section) {
            case 'repositoryLink':
              this.repositoryLink = newContent;
              break;
            case 'outOfScope':
              this.outOfScopeContent = newContent;
              break;
            case 'strategy':
              this.strategyContent = newContent;
              break;
            case 'limitations':
              this.limitationsContent = newContent;
              break;
            case 'assumptions':
              this.assumptionsContent = newContent;
              break;
            case 'team':
              this.teamContent = newContent;
              break;
          }

          this.autoSaveToDatabase();

          this.cdr.detectChanges();
          this.toastService.success(`Sección "${sectionName}" mejorada con IA exitosamente`);
        }),
        catchError((err) => {
          const errorMsg = err?.message || 'Error desconocido al mejorar con IA';
          (this as any)[errorMap[section]] = errorMsg;
          this.toastService.error(`Error al mejorar "${sectionName}": ${errorMsg}`);
          return of(null);
        }),
        finalize(() => {
          (this as any)[loadingMap[section]] = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe();
  }

  // === GUARDAR EN BD ===

  private async performDatabaseSave(): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      return;
    }

    // Optimización: Si solo cambiaron metadatos, usar actualización ligera
    if (this.metadataChanged && !this.structureChanged) {
      const updates: Partial<DbTestPlan> = {
        title: this.testPlanTitle,
        repository_link: this.repositoryLink,
        out_of_scope: this.outOfScopeContent,
        strategy: this.strategyContent,
        limitations: this.limitationsContent,
        assumptions: this.assumptionsContent,
        team: this.teamContent,
      };

      await this.databaseService.updateTestPlan(this.selectedTestPlan.id, updates);

      this.metadataChanged = false;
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

    this.metadataChanged = false;
    this.structureChanged = false;
  }

  private scheduleAutoSaveProcessing(): Promise<void> {
    this.autoSaveQueued = true;

    if (this.autoSavePromise) {
      return this.autoSavePromise;
    }

    this.autoSavePromise = (async () => {
      try {
        do {
          this.autoSaveQueued = false;
          await this.performDatabaseSave();
        } while (this.autoSaveQueued);
      } finally {
        this.autoSavePromise = null;
        this.autoSaveQueued = false;
      }
    })();

    return this.autoSavePromise;
  }

  async autoSaveToDatabase(force: boolean = false): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      return;
    }

    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }

    if (force) {
      await this.scheduleAutoSaveProcessing();
      return;
    }

    this.autoSaveTimer = setTimeout(() => {
      this.autoSaveTimer = null;
      this.scheduleAutoSaveProcessing().catch((error) => {
        console.error('⚠️ Error en auto-guardado diferido:', error);
      });
    }, 800);
  }

  private compactStaticSectionContent(content: string): string {
    return compactStaticSectionText(content, this.huList.length);
  }
}
