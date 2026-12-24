import { Injectable, computed, inject, signal } from '@angular/core';
import { SessionService } from '@core/auth/session.service';
import { AssetEvidence, ExecutionStep, HUData, PlanExecution, TestCaseExecution } from '@domain/models/hu-data.model';
import { TestRunGateway, testRunProgressOf } from '@domain/models/test-run/gateway/test-run.gateway';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { logError, logWarning } from '@shared/utils/log-error';
import { saveExecutionContext } from './execution-context';
import { executionStats, hasContent, withEvidences } from './execution.utils';

/** Ejecución abierta: escenarios, paso activo, guardado y avance de la corrida (test run). */
@Injectable()
export class ExecutionStore {
  private readonly storage = inject(ExecutionStorageService);
  private readonly testRuns = inject(TestRunGateway);
  private readonly session = inject(SessionService);

  readonly hu = signal<HUData | null>(null);
  readonly testPlanId = signal('');
  readonly testPlanTitle = signal('');
  readonly origin = signal('test-runs');
  readonly testRunId = signal('');

  readonly execution = signal<PlanExecution | null>(null);
  readonly cases = computed(() => this.execution()?.testCases ?? []);
  readonly stats = computed(() => executionStats(this.cases()));
  readonly isLoading = signal(true);

  readonly activeCase = signal(0);
  readonly activeStep = signal(0);
  readonly currentStep = computed(() => this.cases()[this.activeCase()]?.steps[this.activeStep()]);
  readonly isHydrating = signal(false);

  /** En fila: con cambios seguidos, el último avance es el que queda guardado. */
  private pendingSync: Promise<void> = Promise.resolve();

  // ── Cambios en memoria ──

  update(change: Partial<PlanExecution>): void {
    this.execution.update((execution) => execution && { ...execution, ...change });
  }

  patchCase(index: number, change: Partial<TestCaseExecution>): void {
    this.update({ testCases: this.cases().map((tc, i) => (i === index ? { ...tc, ...change } : tc)) });
  }

  patchStep(caseIndex: number, stepIndex: number, change: Partial<ExecutionStep>): void {
    const steps = this.cases()[caseIndex]?.steps ?? [];
    this.patchCase(caseIndex, { steps: steps.map((step, i) => (i === stepIndex ? { ...step, ...change } : step)) });
  }

  patchCurrentStep(change: Partial<ExecutionStep>): void {
    this.patchStep(this.activeCase(), this.activeStep(), change);
  }

  replaceEvidences(evidences: AssetEvidence[]): void {
    this.execution.update((execution) => execution && withEvidences(execution, evidences));
  }

  activate(caseIndex: number, stepIndex: number): void {
    this.activeCase.set(caseIndex);
    this.activeStep.set(stepIndex);
  }

  /** Deja activo un escenario y un paso que existan. */
  normalizeActive(): void {
    const caseIndex = Math.max(0, Math.min(this.activeCase(), this.cases().length - 1));
    const steps = this.cases()[caseIndex]?.steps?.length ?? 0;
    this.activate(caseIndex, Math.max(0, Math.min(this.activeStep(), steps - 1)));
  }

  // ── Guardado ──

  /** Guarda la ejecución. Las evidencias no se suben aquí: cada una se sube al crearla o cambiarla. */
  async save(): Promise<void> {
    if (!this.execution()) return;
    this.update({ updatedAt: Date.now() });
    await this.storage.saveExecutionNow(this.execution()!);
    this.rememberContext();
  }

  /** Guarda la ejecución y lleva su avance a la corrida. */
  async saveProgress(): Promise<void> {
    await this.save();
    void this.syncTestRun();
  }

  rememberContext(): void {
    const huId = this.hu()?.id || this.execution()?.huId;
    if (!huId) return;
    saveExecutionContext({
      huId,
      testPlanId: this.testPlanId(),
      testPlanTitle: this.testPlanTitle(),
      executionId: this.execution()?.id || '',
      activeTestCaseIndex: this.activeCase(),
      activeStepIndex: this.activeStep(),
      origin: this.origin(),
      testRunId: this.testRunId(),
    });
  }

  /** Crea y guarda una ejecución nueva con los escenarios de la HU. */
  async create(): Promise<void> {
    const hu = this.hu();
    if (!hu?.detailedTestCases) return;
    const execution = this.storage.createPlanExecution(hu.id, hu.title, hu.detailedTestCases);
    // El UUID de la HU permite volver a sincronizarla con el plan.
    this.execution.set(hu.dbUuid ? { ...execution, huDbUuid: hu.dbUuid } : execution);
    this.storage.setActiveExecutionId(execution.id);
    await this.storage.saveExecutionNow(this.execution()!);
  }

  /** Vincula la ejecución con su corrida. Si falla, la ejecución sigue funcionando. */
  async linkToTestRun(testRunId: string, executionId: string): Promise<void> {
    try {
      const userId = await this.session.sessionUserId();
      if (!userId) return;
      this.testRunId.set(testRunId);
      await this.testRuns.linkExecution(testRunId, userId, executionId);
    } catch (error) {
      logWarning('No se pudo vincular la ejecución con su corrida', error);
    }
  }

  private syncTestRun(): Promise<void> {
    this.pendingSync = this.pendingSync.then(() => this.sendTestRunProgress());
    return this.pendingSync;
  }

  private async sendTestRunProgress(): Promise<void> {
    if (!this.testRunId() || !this.execution()) return;
    try {
      const userId = await this.session.sessionUserId();
      if (!userId) return;
      // El id puede ser de test_runs o de la ejecución (exec_…); el repositorio filtra según el caso.
      const { status, completed, total } = testRunProgressOf(this.cases().map((tc) => tc.status));
      await this.testRuns.updateProgress(this.testRunId(), userId, { status, completed, total });
    } catch (error) {
      logError('Error al sincronizar el avance de la corrida', error);
    }
  }

  // ── Evidencias ──

  /** Completa las evidencias que siguen sin contenido; lo que se escribió o editó mientras se descargaban se conserva. */
  fillEvidences(downloaded: AssetEvidence[]): void {
    const evidences = this.cases().flatMap((tc) => tc.steps.flatMap((step) => step.evidences ?? []));
    const missing = new Map(evidences.filter((evidence) => !hasContent(evidence)).map((ev) => [ev.id, ev]));
    this.replaceEvidences(
      downloaded
        .filter(({ id }) => missing.has(id))
        .map((evidence) => ({ ...evidence, description: missing.get(evidence.id)!.description })),
    );
  }

  /** Descarga solo las evidencias del paso activo que falten en memoria. */
  async hydrateCurrentStep(): Promise<void> {
    const evidences = this.currentStep()?.evidences ?? [];
    if (evidences.every(hasContent)) return;
    this.isHydrating.set(true);
    try {
      this.fillEvidences(await this.storage.hydrateStepEvidence(evidences));
    } catch (error) {
      logWarning('No se pudieron descargar las evidencias del paso', error);
    } finally {
      this.isHydrating.set(false);
    }
  }
}
