import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HUData } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { logError } from '@shared/utils/log-error';
import { filter } from 'rxjs';
import { ExecutionStore } from './execution.store';
import { casesFromHu, huFromRecord } from './execution.utils';

/**
 * Mantiene al día la HU de la ejecución. La ejecución es una foto de la HU en el momento en que se
 * creó: después solo se actualiza su título; los escenarios se copian únicamente si no tiene ninguno.
 */
@Injectable()
export class HuSnapshotStore {
  private readonly exec = inject(ExecutionStore);
  private readonly database = inject(DatabaseService);
  private readonly storage = inject(ExecutionStorageService);
  private readonly huSync = inject(HuSyncService);
  private readonly destroyRef = inject(DestroyRef);

  async applyLatest(): Promise<void> {
    const hu = this.exec.hu();
    if (!hu?.id) return;
    const known = this.huSync.getLatestHu(hu.id);
    const isComplete = !!known?.detailedTestCases?.length && known.detailedTestCases.every((tc) => !!tc.dbId);
    const latest = isComplete ? known : ((await this.readFromDatabase(hu)) ?? known);
    if (latest) await this.apply(latest);
  }

  /** Sigue los cambios que otras pantallas hagan en la HU desde ahora. */
  watch(): void {
    const hu = this.exec.hu();
    if (!hu?.id) return;
    const openedAt = Date.now();
    this.huSync
      .watchHuWithTimestamp(hu.id)
      .pipe(
        // Al suscribirse llega de inmediato la última versión conocida, que ya se aplicó.
        filter(({ updatedAt }) => updatedAt > openedAt),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((update) => void this.apply(update.hu));
  }

  private async readFromDatabase(hu: HUData): Promise<HUData | null> {
    const execution = this.exec.execution();
    const uuid = hu.dbUuid || execution?.huDbUuid || (hu.id.length > 30 ? hu.id : null);
    if (!uuid) return null;
    try {
      const record = await this.database.getUserStoryWithTestCases(uuid);
      if (!record) return null;
      if (execution && !execution.huDbUuid) {
        this.exec.update({ huDbUuid: record.id });
        await this.storage.saveExecutionNow(this.exec.execution()!);
      }
      const latest = huFromRecord(record);
      this.huSync.publishHuUpdate(latest, this.exec.testPlanId(), 'execution');
      return latest;
    } catch (error) {
      logError('Error al descargar la HU para sincronizarla', error);
      return null;
    }
  }

  private async apply(hu: HUData): Promise<void> {
    this.exec.hu.set(hu);
    const execution = this.exec.execution();
    if (!execution || !hu.detailedTestCases) return;
    if (execution.testCases.length) {
      if (!hu.detailedTestCases.length || execution.huTitle === hu.title) return;
      this.exec.update({ huTitle: hu.title });
      await this.exec.saveProgress();
      return;
    }
    this.exec.update({ huTitle: hu.title, testCases: casesFromHu(hu.detailedTestCases, execution) });
    await this.exec.save();
    this.exec.normalizeActive();
  }
}
