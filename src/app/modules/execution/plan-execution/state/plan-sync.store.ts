import { Injectable, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { SyncChange, SyncPreview } from '@domain/usecases/settings-sync/execution-plan-sync';
import { ExecutionPlanSyncService } from '@domain/usecases/settings-sync/execution-plan-sync.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { logError } from '@shared/utils/log-error';
import { ExecutionStore } from './execution.store';
import { cloneExecution } from './execution.utils';

/** Lleva al plan de pruebas los escenarios agregados, editados o eliminados en la ejecución. */
@Injectable()
export class PlanSyncStore {
  private readonly exec = inject(ExecutionStore);
  private readonly service = inject(ExecutionPlanSyncService);
  private readonly huSync = inject(HuSyncService);
  private readonly toast = inject(ToastService);

  readonly isOpen = signal(false);
  readonly isLoading = signal(false);
  readonly isApplying = signal(false);
  readonly preview = signal<SyncPreview | null>(null);
  readonly error = signal('');
  /** Cambio cuyo detalle está abierto (su lugar en la lista). */
  readonly expanded = signal<number | null>(null);

  readonly changes = computed(() => this.preview()?.changes ?? []);
  readonly selected = computed(() => this.changes().filter((change) => change.selected));
  readonly counts = computed(() => {
    const count = (kind: SyncChange['kind']) => this.changes().filter((change) => change.kind === kind).length;
    return { update: count('update'), create: count('create'), delete: count('delete') };
  });

  toggleDetail(index: number): void {
    this.expanded.update((expanded) => (expanded === index ? null : index));
  }

  select(index: number, selected: boolean): void {
    this.setChanges((change, i) => (i === index ? { ...change, selected } : change));
  }

  selectAll(selected: boolean): void {
    this.setChanges((change) => ({ ...change, selected }));
  }

  private setChanges(update: (change: SyncChange, index: number) => SyncChange): void {
    this.preview.update((preview) => preview && { ...preview, changes: preview.changes.map(update) });
  }

  async open(): Promise<void> {
    const execution = this.exec.execution();
    if (!execution) return;
    this.isOpen.set(true);
    this.preview.set(null);
    this.error.set('');
    this.expanded.set(null);
    const huId = this.service.resolveHuDbUuid(execution, this.exec.hu());
    if (!huId) {
      this.error.set('No se pudo identificar la HU de esta ejecución en el plan de pruebas.');
      return;
    }
    this.isLoading.set(true);
    try {
      const compared = cloneExecution(execution);
      this.preview.set(await this.service.preview(compared, huId));
      this.exec.update({ huDbUuid: compared.huDbUuid });
    } catch (error) {
      logError('[PLAN-SYNC] Error preparando la vista previa', error);
      this.error.set('Error al comparar la ejecución con el plan de pruebas.');
    } finally {
      this.isLoading.set(false);
    }
  }

  close(): void {
    if (this.isApplying()) return;
    this.reset();
  }

  async apply(): Promise<void> {
    const execution = this.exec.execution();
    if (!execution || this.isApplying()) return;
    const selected = this.selected();
    if (!selected.length) {
      this.toast.warning('Selecciona al menos un cambio para sincronizar');
      return;
    }
    const huId = this.service.resolveHuDbUuid(execution, this.exec.hu());
    if (!huId) {
      this.toast.error('No se pudo identificar la HU de esta ejecución');
      return;
    }
    this.isApplying.set(true);
    try {
      await this.applyTo(cloneExecution(execution), huId, selected);
    } catch (error) {
      logError('[PLAN-SYNC] Error aplicando la sincronización', error);
      this.toast.error('Error al sincronizar con el plan de pruebas');
    } finally {
      this.isApplying.set(false);
    }
  }

  private async applyTo(
    execution: ReturnType<typeof cloneExecution>,
    huId: string,
    selected: SyncChange[],
  ): Promise<void> {
    // El servicio anota en la copia los ids con los que quedaron los escenarios en el plan.
    const { applied, failures, updatedHu } = await this.service.apply(execution, huId, selected, this.exec.hu());
    if (updatedHu) this.huSync.publishHuUpdate(updatedHu, this.exec.testPlanId(), 'execution');
    this.exec.execution.set(execution);
    await this.exec.save();
    if (failures.length) {
      this.toast.error(`No se pudieron sincronizar ${failures.length} escenario(s): ${failures.join(', ')}`);
      this.isApplying.set(false);
      await this.open();
      return;
    }
    this.toast.success(`Plan de pruebas actualizado: ${applied} cambio(s) sincronizado(s)`);
    this.reset();
  }

  private reset(): void {
    this.isOpen.set(false);
    this.preview.set(null);
    this.error.set('');
  }
}
