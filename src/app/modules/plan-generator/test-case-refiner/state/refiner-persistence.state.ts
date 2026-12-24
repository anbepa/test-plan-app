import { ChangeDetectorRef, inject } from '@angular/core';
import { HUData } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ToastService } from '@core/services/toast.service';
import { DbTestCaseWithRelations } from '@domain/models/database.model';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { UserStoryGateway } from '@domain/models/user-story/gateway/user-story.gateway';
import { TestPlanGateway } from '@domain/models/test-plan/gateway/test-plan.gateway';
import { errorMessage } from '@shared/utils/error-message';
import { logError, logWarning } from '@shared/utils/log-error';

/** Datos de la HU en el editor: carga desde la base de datos y guardado de la HU con sus casos. */
export abstract class RefinerPersistenceState {
  protected databaseService = inject(DatabaseService);
  private readonly userStories = inject(UserStoryGateway);
  private readonly testPlans = inject(TestPlanGateway);
  protected toastService = inject(ToastService);
  protected cdr = inject(ChangeDetectorRef);
  private huSyncService = inject(HuSyncService);

  hu: HUData | null = null;
  testPlanId: string = '';
  isLoading: boolean = false;
  isLoadingDb: boolean = true;

  editedHuId: string = '';
  editedTitle: string = '';
  editedDescription: string = '';
  editedAcceptanceCriteria: string = '';
  editedSprint: string = '';
  editedCellName: string = '';
  editedSelectedTechnique: string = '';
  editedContext: string = '';

  protected userStoryDbId: string | null = null;
  private existingDbTestCases: DbTestCaseWithRelations[] = [];

  protected async saveData(): Promise<boolean> {
    if (!this.hu || !this.testPlanId) return false;

    try {
      this.isLoading = true;

      // Try loading metadata. If not found, we'll try to create it.
      try {
        await this.loadUserStoryData(false);
      } catch (loadError) {
        logError(`[Refiner saveData] Error al cargar HU existente`, errorMessage(loadError));
        this.userStoryDbId = null; // Reset to allow creation
      }

      this.normalizeDetailedTestCasesForPersistence();

      // If still no DB ID, it means this HU hasn't been saved to Supabase yet.
      // We'll create it now.
      if (!this.userStoryDbId) {
        await this.createUserStoryInDb();
      } else {
        // If it exists, update metadata first
        await this.updateUserStoryMetadata(this.userStoryDbId);
      }

      if (!this.userStoryDbId) throw new Error('No se pudo establecer o crear el User Story en la base de datos');

      await this.syncTestCasesWithDatabase(this.userStoryDbId);
      this.huSyncService.publishHuUpdate(this.hu, this.testPlanId, 'refiner');

      this.isLoading = false;
      this.cdr.markForCheck();
      return true;
    } catch (error) {
      logError('Error al guardar', error);
      this.toastService.error('Error al guardar los cambios en la base de datos');
      this.isLoading = false;
      this.cdr.markForCheck();
      return false;
    }
  }

  /** Creates the user story in Supabase if it doesn't exist yet. */
  private async createUserStoryInDb(): Promise<void> {
    if (!this.hu || !this.testPlanId) return;

    const payload = {
      test_plan_id: this.testPlanId,
      custom_id: this.editedHuId || this.hu.id,
      title: this.editedTitle || this.hu.title,
      sprint: this.editedSprint || this.hu.sprint || '',
      description: this.editedDescription || this.hu.originalInput?.description || '',
      acceptance_criteria: this.editedAcceptanceCriteria || this.hu.originalInput?.acceptanceCriteria || '',
      generation_mode: this.hu.originalInput?.generationMode || 'text',
      refinement_technique: this.editedSelectedTechnique || this.hu.refinementTechnique || '',
      refinement_context: this.editedContext || this.hu.refinementContext || '',
    };

    const newId = await this.userStories.create(payload);
    if (newId) {
      this.userStoryDbId = newId;
      this.hu.dbUuid = newId;
    }
  }

  private normalizeDetailedTestCasesForPersistence(): void {
    if (!this.hu?.detailedTestCases) return;

    this.hu.detailedTestCases = this.hu.detailedTestCases.map((tc, tcIndex) => {
      const normalizedSteps = (tc.steps || []).map((step, stepIndex) => ({
        ...step,
        numero_paso: stepIndex + 1,
        accion: (step.accion || '').trim() || `Paso ${stepIndex + 1}`,
      }));

      return {
        ...tc,
        title: (tc.title || '').trim() || `Caso de prueba ${tcIndex + 1}`,
        preconditions: (tc.preconditions || '').trim(),
        expectedResults: (tc.expectedResults || '').trim(),
        position: tcIndex + 1,
        steps: normalizedSteps,
      };
    });
  }

  protected async initializeData(): Promise<void> {
    try {
      this.isLoadingDb = true;
      this.cdr.detectChanges();
      await Promise.all([this.loadUserStoryData(true), this.loadCellName()]);
    } catch (error) {
      logError('Error al inicializar datos del refinador', error);
    } finally {
      this.isLoadingDb = false;
      this.cdr.detectChanges();
    }
  }

  private async loadUserStoryData(syncCasesFromDb: boolean = true): Promise<void> {
    if (!this.hu || !this.testPlanId) return;

    const ref = this.hu.dbUuid ? { id: this.hu.dbUuid } : { testPlanId: this.testPlanId, customId: this.hu.id };

    let userStory: any = null;
    try {
      let data;
      try {
        data = await this.userStories.findWithTestCases(ref);
      } catch (error: any) {
        // Cualquier otro error (406, 401, etc.) es un problema de API/autenticación
        logError(
          `[Refiner loadUserStoryData] Error en consulta a BD. Código: ${error.code}, Mensaje: ${error.message}`,
        );
        throw new Error(`Error consultando HU de BD: ${error.code} - ${error.message}`);
      }

      if (!data) {
        // Normal: la HU aún no existe en BD
        logWarning(`[Refiner loadUserStoryData] HU no encontrada en BD (PGRST116). Será creada nueva.`);
        this.userStoryDbId = null;
        return;
      }

      userStory = data;
      this.userStoryDbId = userStory?.id || null;
      if (this.hu && this.userStoryDbId) this.hu.dbUuid = this.userStoryDbId;
    } catch (err) {
      logError(`[Refiner loadUserStoryData] Excepción capturada`, errorMessage(err) || err);
      // Re-throw to prevent silent failures and duplicate HU creation
      throw err;
    }

    if (userStory?.custom_id) this.editedHuId = userStory.custom_id;
    if (userStory?.title) this.editedTitle = userStory.title;
    if (userStory?.sprint) this.editedSprint = userStory.sprint;

    if (userStory?.description != null) {
      this.editedDescription = userStory.description;
      if (this.hu) this.hu.originalInput.description = userStory.description;
    }

    if (userStory?.acceptance_criteria != null) {
      this.editedAcceptanceCriteria = userStory.acceptance_criteria;
      if (this.hu) this.hu.originalInput.acceptanceCriteria = userStory.acceptance_criteria;
    }

    if (userStory?.refinement_technique) {
      this.editedSelectedTechnique = userStory.refinement_technique;
      if (this.hu) this.hu.refinementTechnique = userStory.refinement_technique;
    }

    if (userStory?.refinement_context) {
      this.editedContext = userStory.refinement_context;
      if (this.hu) this.hu.refinementContext = userStory.refinement_context;
    }

    this.existingDbTestCases = this.sortTestCasesByPosition(userStory?.test_cases || []);

    if (syncCasesFromDb && this.hu) {
      this.hu.detailedTestCases = this.existingDbTestCases.map((dbTc) => {
        const sortedSteps = (dbTc.test_case_steps || []).sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0));

        return {
          dbId: dbTc.id,
          position: dbTc.position ?? undefined,
          title: dbTc.title || 'Sin título',
          preconditions: dbTc.preconditions || '',
          steps: sortedSteps.map((step, stepIdx) => ({
            dbId: step.id,
            numero_paso: step.step_number ?? stepIdx + 1,
            accion: step.action || '',
          })),
          expectedResults: dbTc.expected_results || '',
        };
      });
    }

    this.alignLocalTestCasesWithDb();
  }

  private sortTestCasesByPosition(testCases: DbTestCaseWithRelations[]): DbTestCaseWithRelations[] {
    return [...(testCases || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  }

  private alignLocalTestCasesWithDb(): void {
    if (!this.hu?.detailedTestCases?.length || !this.existingDbTestCases.length) return;

    this.hu.detailedTestCases.forEach((tc, tcIdx) => {
      const dbTc = this.existingDbTestCases[tcIdx];
      if (!dbTc) return;

      tc.dbId = tc.dbId || dbTc.id || undefined;
      tc.position = tc.position ?? dbTc.position ?? undefined;

      const sortedSteps = (dbTc.test_case_steps || []).sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0));
      tc.steps?.forEach((step, stepIdx) => {
        const dbStep = sortedSteps[stepIdx];
        if (dbStep) step.dbId = step.dbId || dbStep.id || undefined;
      });
    });
  }

  private async updateUserStoryMetadata(userStoryId: string): Promise<void> {
    await this.userStories.updateMetadata(userStoryId, {
      custom_id: this.editedHuId || null,
      title: this.editedTitle || null,
      sprint: this.editedSprint || null,
      description: this.editedDescription || null,
      acceptance_criteria: this.editedAcceptanceCriteria || null,
      refinement_technique: this.editedSelectedTechnique || null,
      refinement_context: this.editedContext || null,
    });

    if (this.editedCellName && this.testPlanId) {
      // Como antes, un fallo al guardar la célula no bloquea el guardado de la HU.
      await this.testPlans.setCellName(this.testPlanId, this.editedCellName).catch(() => undefined);
    }
  }

  private async loadCellName(): Promise<void> {
    if (!this.testPlanId) return;

    const cellName = await this.testPlans.getCellName(this.testPlanId).catch(() => null);
    if (cellName) this.editedCellName = cellName;
  }

  private async syncTestCasesWithDatabase(userStoryId: string): Promise<void> {
    if (!this.hu?.detailedTestCases) return;

    this.hu.detailedTestCases.forEach((tc) => {
      tc.steps = tc.steps || [];
      tc.steps.forEach((step, idx) => {
        step.numero_paso = idx + 1;
        if (!step.accion?.trim()) step.accion = `Paso ${idx + 1}`;
      });
    });

    await this.databaseService.smartUpdateUserStoryTestCases(userStoryId, this.hu.detailedTestCases);
    // Reload from DB to sync dbIds on newly inserted test cases
    await this.loadUserStoryData();
  }
}
