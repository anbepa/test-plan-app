import { inject } from '@angular/core';
import {
  HUData,
  PlanExecution,
  ExecutionStep,
  DetailedTestCase,
  TestCaseExecution,
} from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { Subscription } from 'rxjs';

import { ReportExportState } from './report-export.state';
import { logError } from '@shared/utils/log-error';

/** Mantiene la ejecución al día cuando la HU cambia en el plan. */
export abstract class HuReconcileState extends ReportExportState {
  private databaseService = inject(DatabaseService);
  protected huSyncService = inject(HuSyncService);
  protected huSyncSubscription: Subscription | null = null;
  /** Timestamp de cuando el componente terminó de cargar — filtra emits stale del BehaviorSubject */
  protected componentLoadedAt: number = 0;

  protected async applyLatestHuSnapshot(): Promise<void> {
    if (!this.hu?.id) return;

    // 1. Intentar obtener del servicio de sincronización (cache rápido)
    let latestHu = this.huSyncService.getLatestHu(this.hu.id);

    // 2. Si no hay datos detallados o faltan IDs de BD, forzar descarga desde la base de datos (Fuente de Verdad)
    const hasDetailedData =
      latestHu &&
      latestHu.detailedTestCases &&
      latestHu.detailedTestCases.length > 0 &&
      latestHu.detailedTestCases.every((tc) => !!tc.dbId);

    if (!hasDetailedData) {
      try {
        // Prioridad para encontrar el UUID de la HU: dbUuid -> execution.huDbUuid -> id (si es UUID)
        const huUuid = this.hu.dbUuid || this.execution?.huDbUuid || (this.hu.id.length > 30 ? this.hu.id : null);

        if (huUuid) {
          const fullHuDb = await this.databaseService.getUserStoryWithTestCases(huUuid);
          if (fullHuDb) {
            latestHu = {
              id: fullHuDb.custom_id || fullHuDb.id!,
              dbUuid: fullHuDb.id,
              title: fullHuDb.title,
              sprint: fullHuDb.sprint || '',
              originalInput: {
                generationMode: (fullHuDb.generation_mode || 'text') as 'text',
                description: fullHuDb.description || '',
                acceptanceCriteria: fullHuDb.acceptance_criteria || '',
              },
              detailedTestCases: (fullHuDb.test_cases || []).map((tc) => ({
                dbId: tc.id,
                title: tc.title,
                preconditions: tc.preconditions!,
                steps: (tc.test_case_steps || []).map((step) => ({
                  dbId: step.id,
                  numero_paso: step.step_number,
                  accion: step.action,
                })),
                expectedResults: tc.expected_results!,
              })),
            };

            // Si el execution no tenía el UUID, asignárselo ahora
            if (this.execution && !this.execution.huDbUuid) {
              this.execution.huDbUuid = fullHuDb.id;
              await this.storageService.saveExecutionNow(this.execution);
            }

            // Actualizar el servicio de sincronización con la verdad de la DB
            this.huSyncService.publishHuUpdate(latestHu, this.testPlanId, 'execution');
          }
        }
      } catch (err) {
        logError('Error al descargar HU desde DB para sincronización', err);
      }
    }

    if (!latestHu) return;

    await this.applyHuChanges(latestHu, false);
  }

  protected subscribeToHuUpdates(): void {
    if (!this.hu?.id) return;

    this.huSyncSubscription?.unsubscribe();
    this.huSyncSubscription = this.huSyncService
      .watchHuWithTimestamp(this.hu.id)
      .subscribe(async ({ hu: updatedHu, updatedAt }) => {
        // Ignorar emits que ocurrieron ANTES de que este componente terminara de cargar
        // (el BehaviorSubject emite inmediatamente el último valor al suscribirse)
        if (updatedAt <= this.componentLoadedAt) return;
        await this.applyHuChanges(updatedHu, true);
      });
  }

  private async applyHuChanges(updatedHu: HUData, _notify: boolean): Promise<void> {
    this.hu = updatedHu;

    // Root Fix: If the update has NO test cases but we already have an execution with test cases,
    // IGNORE the update. This prevents stale/empty sync from clearing your progress.
    if (!updatedHu.detailedTestCases || updatedHu.detailedTestCases.length === 0) {
      if (this.execution && this.execution.testCases.length > 0) {
        return;
      }
    }

    if (!updatedHu.detailedTestCases || !this.execution) {
      return;
    }

    // ── Guard: Si la ejecución ya fue creada y tiene casos, NUNCA sincronizamos con la HU original. ──
    // Según la regla de negocio: una ejecución (Test Run) es un snapshot estático en el tiempo.
    // Una vez en "manual-execution", se desvincula de los cambios en tiempo real de la HU (/viewer/hu-scenarios).
    if (this.execution && this.execution.testCases && this.execution.testCases.length > 0) {
      if (this.execution.huTitle !== updatedHu.title) {
        this.execution.huTitle = updatedHu.title;
        await this.fastSaveExecutionState();
      }
      return;
    }

    // Si llegamos aquí, es porque la ejecución AÚN no tiene casos (recién creada o en blanco).
    // En este caso excepcional sí copiamos la estructura inicial de la HU.
    this.execution.huTitle = updatedHu.title;
    this.execution.testCases = await this.reconcileExecutionWithHu(
      this.execution.testCases,
      updatedHu.detailedTestCases || [],
    );

    this.execution.updatedAt = Date.now();
    await this.storageService.saveExecutionNow(this.execution);
    this.persistExecutionContext();
    this.normalizeActiveSelection();
    await this.updateStats();
  }

  private async reconcileExecutionWithHu(
    currentCases: TestCaseExecution[],
    updatedCases: DetailedTestCase[],
  ): Promise<TestCaseExecution[]> {
    const evidenceIdsToKeep = new Set<string>();
    const reconciledCases: TestCaseExecution[] = [];

    // Asegurar que las listas de eliminados existen
    const deletedDbIds = new Set(this.execution?.deletedTestCaseDbIds || []);
    const deletedTitles = new Set((this.execution?.deletedTestCaseTitles || []).map((t) => t.toLowerCase().trim()));

    // Mapear casos actuales por dbId y por título para búsquedas rápidas
    const currentByDbId = new Map(currentCases.filter((c) => !!c.dbId).map((c) => [c.dbId!, c]));
    const currentByTitle = new Map(currentCases.map((c) => [c.title.trim().toLowerCase(), c]));

    for (let tcIndex = 0; tcIndex < (updatedCases || []).length; tcIndex++) {
      const tc = updatedCases[tcIndex];
      const normalizedTcTitle = tc.title.trim().toLowerCase();

      // 1. SI EL CASO ESTÁ MARCADO COMO ELIMINADO (por ID o por TÍTULO), SALTARLO
      if (tc.dbId && deletedDbIds.has(tc.dbId)) {
        continue;
      }

      if (deletedTitles.has(normalizedTcTitle)) {
        continue;
      }

      // 2. Intentar buscar por dbId (Fuente de Verdad más estable)
      let currentTc = tc.dbId ? currentByDbId.get(tc.dbId) : null;

      // 3. Si no hay dbId o no se encontró, intentar por título exacto
      if (!currentTc) {
        currentTc = currentByTitle.get(normalizedTcTitle);
      }

      // 4. Fallback al índice SOLO si el número de casos coincide exactamente
      if (!currentTc && currentCases.length === updatedCases.length) {
        currentTc = currentCases[tcIndex];
      }

      // IMPORTANTE: Si la ejecución ya tiene casos y NO encontramos este caso del HU en ella
      if (!currentTc && currentCases.length > 0) {
        const titleExistsSomewhere = currentCases.some((c) => c.title.trim().toLowerCase() === normalizedTcTitle);
        const dbIdExistsSomewhere = tc.dbId && currentCases.some((c) => c.dbId === tc.dbId);

        if (!titleExistsSomewhere && !dbIdExistsSomewhere && (tc.dbId || tcIndex < currentCases.length)) {
          continue;
        }
      }

      const currentSteps = currentTc?.steps || [];
      const reconciledSteps: ExecutionStep[] = (tc.steps || []).map((step, stepIndex) => {
        const matchedStep = this.matchStep(currentSteps, step, stepIndex);

        const stepResult: ExecutionStep = {
          stepId: matchedStep?.stepId || `${tc.title.replace(/\s+/g, '_')}_step_${stepIndex}`,
          dbId: step.dbId,
          numero_paso: step.numero_paso,
          accion: matchedStep ? matchedStep.accion : step.accion,
          status: matchedStep?.status || 'pending',
          notes: matchedStep?.notes || '',
          evidences: matchedStep?.evidences || [],
          evidenceColumns: matchedStep?.evidenceColumns,
          evidenceRows: matchedStep?.evidenceRows,
        };

        if (stepResult.evidences) {
          stepResult.evidences.forEach((ev) => evidenceIdsToKeep.add(ev.id));
        }

        return stepResult;
      });

      reconciledCases.push({
        testCaseId: currentTc?.testCaseId || `tc_${tcIndex}`,
        dbId: tc.dbId || currentTc?.dbId,
        title: currentTc ? currentTc.title : tc.title,
        preconditions: currentTc ? currentTc.preconditions : tc.preconditions,
        steps: reconciledSteps,
        expectedResults: currentTc ? currentTc.expectedResults : tc.expectedResults,
        startedAt: currentTc?.startedAt,
        completedAt: currentTc?.completedAt,
        notes: currentTc?.notes,
        status: currentTc?.status || 'pending',
      });
    }

    // Ahora, identificar evidencias huérfanas
    const orphanedEvidenceIds: string[] = [];
    currentCases.forEach((tc) => {
      tc.steps.forEach((step) => {
        if (step.evidences) {
          step.evidences.forEach((ev) => {
            if (!evidenceIdsToKeep.has(ev.id)) {
              orphanedEvidenceIds.push(ev.id);
            }
          });
        }
      });
    });

    // Limpiar evidencias huérfanas en segundo plano si hay alguna
    if (orphanedEvidenceIds.length > 0) {
      void this.storageService.cleanupOrphanedImages(orphanedEvidenceIds).catch((err) => {
        logError('Error limpiando evidencias huérfanas', err);
      });
    }

    return reconciledCases;
  }

  private matchStep(currentSteps: ExecutionStep[], targetStep: any, stepIndex: number): ExecutionStep | null {
    if (!currentSteps || currentSteps.length === 0) return null;

    // 1. Coincidencia por dbId
    if (targetStep.dbId) {
      const byDbId = currentSteps.find((s) => s.dbId === targetStep.dbId);
      if (byDbId) return byDbId;
    }

    const normalize = (value: string) => (value || '').trim().toLowerCase();
    const targetAction = normalize(targetStep.accion);

    // 2. Coincidencia exacta por acción
    const byAction = currentSteps.find((step) => normalize(step.accion) === targetAction);
    if (byAction) return byAction;

    // 3. Coincidencia difusa
    const fuzzyMatch = currentSteps.find((step) => {
      const stepAction = normalize(step.accion);
      return stepAction.includes(targetAction) || targetAction.includes(stepAction);
    });
    if (fuzzyMatch) return fuzzyMatch;

    // 4. Fallback por índice si es razonable
    return currentSteps[stepIndex] || null;
  }

  protected buildHuFromExecution(execution: PlanExecution): HUData {
    return {
      id: execution.huId,
      dbUuid: execution.huDbUuid,
      title: execution.huTitle,
      sprint: '',
      originalInput: {
        generationMode: 'text',
        description: '',
        acceptanceCriteria: '',
      },
      detailedTestCases: (execution.testCases || []).map((tc) => ({
        dbId: tc.dbId,
        title: tc.title,
        preconditions: tc.preconditions,
        steps: (tc.steps || []).map((step) => ({
          dbId: step.dbId,
          numero_paso: step.numero_paso,
          accion: step.accion,
        })),
        expectedResults: tc.expectedResults,
      })),
    };
  }
}
