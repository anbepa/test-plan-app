import { ChangeDetectorRef, inject } from '@angular/core';
import { HUData, PlanExecution } from '@shared/models/hu-data.model';
import { ExecutionStorageService } from '@core/database/execution-storage.service';
import { ToastService } from '@core/services/toast.service';
import { SessionService } from '@core/auth/session.service';
import { TestRunPort, testRunProgressOf } from '@core/data/ports/test-run.port';

/** Ejecución abierta: caso y paso activos, guardado, estadísticas y vínculo con la corrida (test run). */
export abstract class ExecutionCoreState {
  protected storageService = inject(ExecutionStorageService);
  protected toastService = inject(ToastService);
  protected cdr = inject(ChangeDetectorRef);
  private readonly session = inject(SessionService);
  protected readonly testRunRepo = inject(TestRunPort);
  private readonly EXEC_CONTEXT_KEY = 'execute_plan_context_v2';

  hu: HUData | null = null;
  testPlanId: string = '';
  testPlanTitle: string = '';
  origin: string = 'test-runs';
  protected testRunId: string = '';
  private pendingSync: Promise<void> = Promise.resolve();
  execution: PlanExecution | null = null;
  activeTestCaseIndex = 0;
  activeStepIndex = 0;
  showImageEditor = false;
  showDeleteModal = false;
  editingImageId: string | null = null;
  hasUnsavedChanges = false;
  isLoading = true;
  isHydratingEvidence = false;

  stats: any = null;

  protected async createNewExecution(): Promise<void> {
    if (!this.hu?.detailedTestCases) return;

    this.execution = this.storageService.createPlanExecution(this.hu.id, this.hu.title, this.hu.detailedTestCases);

    // Almacenar el UUID de la base de datos para facilitar re-sincronizaciones
    if (this.hu.dbUuid) {
      this.execution.huDbUuid = this.hu.dbUuid;
    }

    await this.storageService.saveExecutionNow(this.execution);
  }

  /** Links an execution ID back to the test_runs table */
  protected async linkExecutionToTestRun(testRunId: string, executionId: string): Promise<void> {
    try {
      const userId = await this.session.sessionUserId();
      if (!userId) return;
      this.testRunId = testRunId;
      await this.testRunRepo.linkExecution(testRunId, userId, executionId);
    } catch {
      // Se ignora: el fallo no es crítico para el flujo.
    }
  }

  /** Syncs derived status from execution testCases back to test_runs table */
  protected syncTestRunStatus(): Promise<void> {
    // En fila: con cambios seguidos, el último avance es el que queda guardado.
    this.pendingSync = this.pendingSync.then(() => this.sendTestRunStatus());
    return this.pendingSync;
  }

  private async sendTestRunStatus(): Promise<void> {
    if (!this.testRunId || !this.execution) return;
    try {
      const userId = await this.session.sessionUserId();
      if (!userId) return;

      const { status, completed, total } = testRunProgressOf((this.execution.testCases || []).map((tc) => tc.status));

      // El id puede ser de test_runs o un execution_id (exec_…); el repositorio filtra según el caso.
      try {
        await this.testRunRepo.updateProgress(this.testRunId, userId, { status, completed, total });
      } catch (error) {
        console.warn('⚠️ No se pudo sincronizar el estado en test_runs:', error);
      }
    } catch (e) {
      console.error('Error en syncTestRunStatus:', e);
    }
  }

  get currentTestCase() {
    return this.execution?.testCases[this.activeTestCaseIndex];
  }

  get currentStep() {
    return this.currentTestCase?.steps[this.activeStepIndex];
  }

  selectTestCase(index: number): void {
    if (index >= 0 && index < (this.execution?.testCases.length || 0)) {
      this.activeTestCaseIndex = index;
      this.activeStepIndex = 0;
      this.editingImageId = null;
      this.showImageEditor = false;
      this.persistExecutionContext();
      this.hydrateCurrentStep();
    }
  }

  selectStep(index: number): void {
    if (index >= 0 && index < (this.currentTestCase?.steps.length || 0)) {
      this.activeStepIndex = index;
      this.editingImageId = null;
      this.showImageEditor = false;
      this.persistExecutionContext();
      this.hydrateCurrentStep();
    }
  }

  protected async autoSaveExecutionState(): Promise<void> {
    if (!this.execution) return;

    // Deshabilitado para evitar subidas redundantes concurrentes que causan race conditions.
    // Las evidencias ya se suben de manera individual e inmediata al crearse/modificarse.
    // await this.syncExecutionImagesToStorage();
    this.execution.updatedAt = Date.now();
    await this.storageService.saveExecutionNow(this.execution);
    this.persistExecutionContext();
    this.syncTestRunStatus();
  }

  /** Guarda solo el JSON de la ejecución (estados/notas) sin re-subir imágenes al Storage. */
  protected async fastSaveExecutionState(): Promise<void> {
    if (!this.execution) return;
    this.execution.updatedAt = Date.now();
    await this.storageService.saveExecutionNow(this.execution);
    this.persistExecutionContext();
    this.syncTestRunStatus();
  }

  private async hydrateExecutionEvidence(): Promise<void> {
    if (!this.execution) return;
    // Kept for export/compatibility — now delegates to full hydration
    await this.storageService.hydrateAllEvidence(this.execution);
  }

  /**
   * Lazy load: descarga solo las imágenes del paso activo.
   * Usa el índice de Storage (buildStorageIndex) para resolver rutas
   * sin re-listar carpetas. Reemplaza a hydrateEvidenceProgressively.
   */
  protected hydrateCurrentStep(): void {
    if (!this.execution) return;
    const step = this.currentTestCase?.steps[this.activeStepIndex];
    if (!step?.evidences?.length) return;

    const hasMissingImages = step.evidences.some(
      (ev) =>
        ev.id &&
        (ev.type === 'csv'
          ? !ev.tabularData && !this.storageService.getCachedImage(ev.id)
          : !ev.base64Data && !this.storageService.getCachedImage(ev.id)),
    );
    if (!hasMissingImages) return;

    this.isHydratingEvidence = true;
    this.cdr.detectChanges();

    this.storageService
      .hydrateStepEvidence(step.evidences)
      .then((hydrated) => {
        step.evidences = hydrated;
        this.isHydratingEvidence = false;
        this.cdr.detectChanges();
      })
      .catch(() => {
        this.isHydratingEvidence = false;
        this.cdr.detectChanges();
      });
  }

  private async syncExecutionImagesToStorage(): Promise<void> {
    if (!this.execution) return;

    for (const testCase of this.execution.testCases) {
      for (const step of testCase.steps) {
        for (const evidence of step.evidences || []) {
          await this.storageService.saveImage(evidence);
        }
      }
    }
  }

  async startFreshExecution(): Promise<void> {
    if (!this.hu?.detailedTestCases) return;

    this.execution = this.storageService.createPlanExecution(this.hu.id, this.hu.title, this.hu.detailedTestCases);
    this.storageService.setActiveExecutionId(this.execution.id);
    await this.storageService.saveExecution(this.execution);

    this.activeTestCaseIndex = 0;
    this.activeStepIndex = 0;
    this.persistExecutionContext();
    await this.updateStats();
    this.toastService.success('Nueva ejecución iniciada');
  }

  async loadExecution(executionId: string): Promise<void> {
    const loaded = await this.storageService.getExecution(executionId);
    if (loaded) {
      this.execution = loaded;
      this.storageService.setActiveExecutionId(loaded.id);
      this.activeTestCaseIndex = 0;
      this.activeStepIndex = 0;
      this.persistExecutionContext();
      await this.updateStats();
      this.toastService.success('Ejecución cargada');
    }
  }

  deleteExecution(): void {
    if (!this.execution) return;
    this.showDeleteModal = true;
  }

  async confirmDeleteExecution(): Promise<void> {
    if (!this.execution) return;

    await this.storageService.deleteExecution(this.execution.id);
    this.execution = null;
    this.stats = null;
    sessionStorage.removeItem(this.EXEC_CONTEXT_KEY);
    this.showDeleteModal = false;
    this.toastService.success('Ejecución eliminada al 100%');
  }

  protected async updateStats(): Promise<void> {
    if (!this.execution) return;

    // Calcular localmente para evitar esperar al debounce del storage service y DB roundtrips
    let totalSteps = 0;
    let executedSteps = 0;
    let totalImages = 0;

    this.execution.testCases.forEach((tc) => {
      tc.steps.forEach((step) => {
        totalSteps++;
        if (step.status === 'completed' || step.status === 'failed') executedSteps++;
        totalImages += (step.evidences || []).length;
      });
    });

    this.stats = {
      totalTestCases: this.execution.testCases.length,
      totalSteps,
      completedSteps: executedSteps,
      completionPercentage: totalSteps > 0 ? (executedSteps / totalSteps) * 100 : 0,
      totalImages,
    };

    this.cdr.detectChanges();
  }

  protected normalizeActiveSelection(): void {
    if (!this.execution?.testCases?.length) {
      this.activeTestCaseIndex = 0;
      this.activeStepIndex = 0;
      return;
    }

    if (this.activeTestCaseIndex >= this.execution.testCases.length) {
      this.activeTestCaseIndex = this.execution.testCases.length - 1;
    }

    const currentTc = this.execution.testCases[this.activeTestCaseIndex];
    if (!currentTc?.steps?.length) {
      this.activeStepIndex = 0;
      return;
    }

    if (this.activeStepIndex >= currentTc.steps.length) {
      this.activeStepIndex = currentTc.steps.length - 1;
    }
  }

  protected persistExecutionContext(): void {
    const huId = this.hu?.id || this.execution?.huId;
    if (!huId) return;

    try {
      localStorage.setItem(
        this.EXEC_CONTEXT_KEY,
        JSON.stringify({
          huId,
          testPlanId: this.testPlanId,
          testPlanTitle: this.testPlanTitle,
          executionId: this.execution?.id || '',
          activeTestCaseIndex: this.activeTestCaseIndex,
          activeStepIndex: this.activeStepIndex,
          origin: this.origin,
          testRunId: this.testRunId,
          updatedAt: Date.now(),
        }),
      );
    } catch {
      // no-op
    }
  }

  protected restoreExecutionContext(): {
    huId: string;
    testPlanId: string;
    testPlanTitle: string;
    executionId: string;
    activeTestCaseIndex: number;
    activeStepIndex: number;
    origin: string;
    testRunId: string;
  } | null {
    try {
      const raw = localStorage.getItem(this.EXEC_CONTEXT_KEY);
      if (!raw) return null;

      const parsed = JSON.parse(raw);
      if (!parsed?.huId) return null;

      return {
        huId: parsed.huId,
        testPlanId: parsed.testPlanId || '',
        testPlanTitle: parsed.testPlanTitle || '',
        executionId: parsed.executionId || '',
        activeTestCaseIndex: Number.isFinite(parsed.activeTestCaseIndex) ? parsed.activeTestCaseIndex : 0,
        activeStepIndex: Number.isFinite(parsed.activeStepIndex) ? parsed.activeStepIndex : 0,
        origin: parsed.origin || 'test-runs',
        testRunId: parsed.testRunId || '',
      };
    } catch {
      return null;
    }
  }
}
