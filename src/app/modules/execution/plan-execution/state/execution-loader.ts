import { Injectable, inject } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { HUData, PlanExecution, TestRun } from '@domain/models/hu-data.model';
import { TestRunGateway } from '@domain/models/test-run/gateway/test-run.gateway';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { logError } from '@shared/utils/log-error';
import { ExecutionContext, readExecutionContext } from './execution-context';
import { ExecutionStore } from './execution.store';
import { huFromExecution, uuidOf } from './execution.utils';
import { HuSnapshotStore } from './hu-snapshot.store';

/** Con qué se abre la pantalla: la HU, la corrida o la ejecución que eligió el usuario. */
export interface ExecutionTarget {
  hu?: HUData;
  testPlanId?: string;
  testPlanTitle?: string;
  origin?: string;
  testRunId?: string;
  /** La corrida, cuando la HU llega sin sus casos: dice cuáles se eligieron. */
  run?: TestRun;
  executionId?: string;
  forceNewExecution?: boolean;
  evidencePlanId?: string;
}

/** Decide qué ejecución se abre: la elegida, la que estaba abierta, la de la corrida, la última o una nueva. */
@Injectable()
export class ExecutionLoader {
  private readonly exec = inject(ExecutionStore);
  private readonly snapshot = inject(HuSnapshotStore);
  private readonly storage = inject(ExecutionStorageService);
  private readonly testRuns = inject(TestRunGateway);
  private readonly toast = inject(ToastService);

  /** Devuelve `false` si no hay ninguna HU para abrir. */
  async load(target: ExecutionTarget): Promise<boolean> {
    this.exec.isLoading.set(true);
    try {
      const saved = readExecutionContext();
      if (!target.hu && !saved) return false;
      this.setOrigin(target, saved);
      const isNew = target.forceNewExecution === true && !!this.exec.hu();
      if (isNew) await this.createNew(target.testRunId);
      else {
        // La HU y la ejecución se piden a la vez.
        this.snapshot.prefetch();
        await this.openExisting(target, saved);
      }

      this.restorePosition(target, saved);
      // Una ejecución nueva puede llevar solo algunos casos: no se compara con la HU.
      if (!target.forceNewExecution) {
        await this.snapshot.applyLatest();
        this.snapshot.watch();
      }
      this.exec.rememberContext();
      this.exec.isLoading.set(false);
      // Las imágenes llegan después, solo las del paso activo.
      void this.exec.hydrateCurrentStep();
    } catch (error) {
      logError('Error al cargar la ejecución', error);
      this.exec.isLoading.set(false);
      this.toast.error('Error al cargar la ejecución');
    }
    return true;
  }

  async startFresh(): Promise<void> {
    if (!this.exec.hu()?.detailedTestCases) return;
    await this.exec.create();
    this.exec.activate(0, 0);
    this.exec.rememberContext();
    this.toast.success('Nueva ejecución iniciada');
  }

  private setOrigin(target: ExecutionTarget, saved: ExecutionContext | null): void {
    const from = target.hu ? target : saved;
    this.exec.hu.set(target.hu ?? null);
    this.exec.testPlanId.set(from?.testPlanId || '');
    this.exec.testPlanTitle.set(from?.testPlanTitle || '');
    this.exec.origin.set(from?.origin || 'test-runs');
    this.exec.testRunId.set(from?.testRunId || '');
  }

  private async createNew(testRunId?: string): Promise<void> {
    await this.exec.create();
    const id = this.exec.execution()?.id;
    if (!id) return;
    if (testRunId) void this.exec.linkToTestRun(testRunId, id);
    // Recargar la página debe abrir esta ejecución, no crear otra vacía en su lugar.
    if (history.state?.forceNewExecution !== true) return;
    history.replaceState({ ...history.state, forceNewExecution: false, executionId: id }, '');
  }

  private async openExisting(target: ExecutionTarget, saved: ExecutionContext | null): Promise<void> {
    const execution = await this.findExecution(target, saved);
    if (!execution) {
      await this.exec.create();
      return;
    }
    this.exec.execution.set(execution);
    this.storage.setActiveExecutionId(execution.id);
    const given = this.exec.hu();
    if (given?.detailedTestCases?.length) return;
    this.exec.hu.set({ ...huFromExecution(execution), dbUuid: execution.huDbUuid || uuidOf(given) });
  }

  private async findExecution(target: ExecutionTarget, saved: ExecutionContext | null): Promise<PlanExecution | null> {
    const get = async (id?: string) => (id ? this.storage.getExecution(id) : null);
    const chosen = await get(target.executionId);
    if (chosen) return chosen;
    // Para buscar otra o crearla hacen falta el número y los casos de la HU.
    if (target.executionId) await this.snapshot.completeHu(target.run);
    return (
      (await get(hasTarget(target) ? '' : saved?.executionId)) ??
      (await get(await this.executionOfRun())) ??
      (await this.latestOf(this.exec.hu()?.id || saved?.huId || ''))
    );
  }

  /** Ejecución de la corrida. En las antiguas, el id de la corrida es el de la ejecución. */
  private async executionOfRun(): Promise<string> {
    const testRunId = this.exec.testRunId();
    if (!testRunId || testRunId.startsWith('exec_')) return testRunId;
    try {
      return (await this.testRuns.findExecutionId(testRunId)) || testRunId;
    } catch (error) {
      logError('Error al buscar la ejecución de la corrida', error);
      return testRunId;
    }
  }

  private async latestOf(huId: string): Promise<PlanExecution | null> {
    const executions = await this.storage.getExecutionsByHU(huId);
    return executions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] ?? null;
  }

  /** Vuelve al paso donde estaba el usuario si es la misma ejecución o la misma corrida. */
  private restorePosition(target: ExecutionTarget, saved: ExecutionContext | null): void {
    const executionId = this.exec.execution()?.id;
    const testRunId = this.exec.testRunId();
    const isSame =
      !hasTarget(target) ||
      (!!executionId && saved?.executionId === executionId) ||
      (!!testRunId && saved?.testRunId === testRunId);
    if (saved && isSame) this.exec.activate(saved.activeTestCaseIndex, saved.activeStepIndex);
    this.exec.normalizeActive();
  }
}

const hasTarget = (target: ExecutionTarget): boolean => !!(target.testRunId || target.executionId || target.hu);
