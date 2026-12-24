import { inject } from '@angular/core';
import { HUData, DetailedTestCase, TestCaseStep } from '@domain/models/hu-data.model';
import { ToastService } from '@core/services/toast.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';

/** Historia de usuario abierta, sus escenarios y el guardado. */
export abstract class ScenariosCoreState {
  protected toastService = inject(ToastService);
  protected huSyncService = inject(HuSyncService);
  protected databaseService = inject(DatabaseService);
  hu: HUData | null = null;
  testPlanId: string = '';

  protected renumberSteps(tc: DetailedTestCase): void {
    (tc.steps || []).forEach((step, idx) => {
      step.numero_paso = idx + 1;
    });
  }

  protected async saveData(successMessage?: string): Promise<boolean> {
    // Intentar usar dbUuid o id (si el id es un UUID)
    const userStoryId = this.hu?.dbUuid || (this.hu?.id?.length && this.hu.id.length > 20 ? this.hu.id : null);

    if (!userStoryId) {
      logError('No se puede guardar: No hay un UUID válido para la HU');
      this.toastService.error('Error de sistema: ID de HU no válido para guardado');
      return false;
    }

    const cases = this.hu!.detailedTestCases || [];

    try {
      await this.databaseService.saveHuScenariosTransactional(userStoryId, cases);
      // BUG 2: usar mensaje personalizado si se provee (ej. al eliminar),
      // en lugar del generico "N escenarios guardados en base de datos".
      this.toastService.success(successMessage ?? `${cases.length} escenarios guardados en base de datos`);

      // ── Recargar desde BD para obtener los dbIds reales ──
      // Esto asegura que la sincronización con PlanExecution (reconciliation) funcione correctamente
      const fullHuDb = await this.databaseService.getUserStoryWithTestCases(userStoryId);

      if (fullHuDb && this.hu) {
        this.hu.detailedTestCases = (fullHuDb.test_cases || []).map((tc: any) => ({
          dbId: tc.id,
          title: tc.title,
          preconditions: tc.preconditions,
          expectedResults: tc.expected_results,
          steps: (tc.test_case_steps || [])
            .sort((a: any, b: any) => (a.step_number || 0) - (b.step_number || 0))
            .map((s: any) => ({
              dbId: s.id,
              numero_paso: s.step_number,
              accion: s.action,
            })),
          isExpanded: false,
        }));
      } else if (this.hu) {
        // Fallback si falla el re-fetch (no ideal)
        this.hu.detailedTestCases = cases.map((tc, _idx) => ({
          ...tc,
          steps: (tc.steps || []).filter((s) => s.accion?.trim()).map((s, sIdx) => ({ ...s, numero_paso: sIdx + 1 })),
        }));
      }

      // Notificar cambios al resto de la app
      if (this.hu) {
        this.huSyncService.publishHuUpdate(this.hu, this.testPlanId, 'viewer');
      }

      return true;
    } catch (error) {
      logError('Error crítico al guardar (Transaction failed)', error);
      this.toastService.error(`No se pudo guardar: ${describeError(error, 'Error de base de datos')}`);
      return false;
    }
  }

  protected cloneTestCase(testCase: DetailedTestCase): DetailedTestCase {
    return { ...testCase, steps: (testCase.steps || []).map((step: TestCaseStep) => ({ ...step })) };
  }
}
