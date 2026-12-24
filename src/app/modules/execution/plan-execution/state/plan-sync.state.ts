import { inject } from '@angular/core';
import { SyncChange, SyncPreview } from '@domain/usecases/settings-sync/execution-plan-sync';
import { ExecutionPlanSyncService } from '@domain/usecases/settings-sync/execution-plan-sync.service';

import { HuReconcileState } from './hu-reconcile.state';
import { logError } from '@shared/utils/log-error';

/** Lleva al plan de pruebas los cambios hechos en la ejecución. */
export abstract class PlanSyncState extends HuReconcileState {
  private planSyncService = inject(ExecutionPlanSyncService);

  // ── Sincronización Ejecución → Plan (HU) ──
  showPlanSyncModal = false;
  isLoadingPlanSync = false;
  isApplyingPlanSync = false;
  planSyncPreview: SyncPreview | null = null;
  planSyncError = '';
  expandedSyncChangeKey: string | null = null;

  // ════════════════════════════════════════════════════════════════════
  // Sincronización Ejecución → Plan de pruebas (HU)
  // ════════════════════════════════════════════════════════════════════

  /** UUID de la HU en la tabla user_stories. */
  private resolveHuDbUuid(): string | null {
    return this.planSyncService.resolveHuDbUuid(this.execution, this.hu);
  }

  get planSyncSelectedCount(): number {
    return (this.planSyncPreview?.changes || []).filter((c) => c.selected).length;
  }

  planSyncCount(kind: SyncChange['kind']): number {
    return (this.planSyncPreview?.changes || []).filter((c) => c.kind === kind).length;
  }

  syncFieldLabels(change: SyncChange): string {
    return change.fields.map((f) => f.label).join(', ');
  }

  syncChangeKey(change: SyncChange): string {
    return `${change.kind}:${change.execTestCaseId || ''}:${change.planCaseId || ''}`;
  }

  toggleSyncChangeDetail(change: SyncChange): void {
    const key = this.syncChangeKey(change);
    this.expandedSyncChangeKey = this.expandedSyncChangeKey === key ? null : key;
  }

  setAllSyncChanges(selected: boolean): void {
    (this.planSyncPreview?.changes || []).forEach((c) => (c.selected = selected));
  }

  async openPlanSync(): Promise<void> {
    if (!this.execution) return;
    this.showPlanSyncModal = true;
    this.planSyncPreview = null;
    this.planSyncError = '';
    this.expandedSyncChangeKey = null;
    this.isLoadingPlanSync = true;
    this.cdr.markForCheck();

    try {
      const huUuid = this.resolveHuDbUuid();
      if (!huUuid) {
        this.planSyncError = 'No se pudo identificar la HU de esta ejecución en el plan de pruebas.';
        return;
      }
      this.planSyncPreview = await this.planSyncService.preview(this.execution!, huUuid);
    } catch (error) {
      logError('[PLAN-SYNC] Error preparando la vista previa', error);
      this.planSyncError = 'Error al comparar la ejecución con el plan de pruebas.';
    } finally {
      this.isLoadingPlanSync = false;
      this.cdr.markForCheck();
    }
  }

  closePlanSync(): void {
    if (this.isApplyingPlanSync) return;
    this.showPlanSyncModal = false;
    this.planSyncPreview = null;
    this.planSyncError = '';
  }

  async applyPlanSync(): Promise<void> {
    if (!this.execution || !this.planSyncPreview || this.isApplyingPlanSync) return;
    const selected = this.planSyncPreview.changes.filter((c) => c.selected);
    if (selected.length === 0) {
      this.toastService.warning('Selecciona al menos un cambio para sincronizar');
      return;
    }
    const huUuid = this.resolveHuDbUuid();
    if (!huUuid) {
      this.toastService.error('No se pudo identificar la HU de esta ejecución');
      return;
    }

    this.isApplyingPlanSync = true;
    this.cdr.markForCheck();

    try {
      const { applied, failures, updatedHu } = await this.planSyncService.apply(
        this.execution,
        huUuid,
        selected,
        this.hu,
      );
      if (updatedHu) {
        // Notificar a otras vistas abiertas (detalle del plan / escenarios de la HU)
        this.huSyncService.publishHuUpdate(updatedHu, this.testPlanId, 'execution');
      }

      this.execution.updatedAt = Date.now();
      await this.storageService.saveExecutionNow(this.execution);
      this.persistExecutionContext();

      if (failures.length === 0) {
        this.toastService.success(`Plan de pruebas actualizado: ${applied} cambio(s) sincronizado(s)`);
        this.showPlanSyncModal = false;
        this.planSyncPreview = null;
      } else {
        this.toastService.error(`No se pudieron sincronizar ${failures.length} escenario(s): ${failures.join(', ')}`);
        this.isApplyingPlanSync = false;
        await this.openPlanSync();
      }
    } catch (error) {
      logError('[PLAN-SYNC] Error aplicando la sincronización', error);
      this.toastService.error('Error al sincronizar con el plan de pruebas');
    } finally {
      this.isApplyingPlanSync = false;
      this.cdr.markForCheck();
    }
  }
}
