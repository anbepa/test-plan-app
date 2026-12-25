import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { DbUserStoryWithRelations } from '@domain/models/database.model';
import { HUData, TestRun } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { logError } from '@shared/utils/log-error';
import { filter } from 'rxjs';
import { ExecutionStore } from './execution.store';
import { huForRun } from '../../runs/run.utils';
import { casesFromHu, huFromRecord, uuidOf } from './execution.utils';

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

  /** Lectura adelantada de la HU: sirve una sola vez, para no aplicar después datos viejos. */
  private prefetched: { uuid: string; record: Promise<DbUserStoryWithRelations | null> } | null = null;

  /** Empieza a leer la HU mientras se busca la ejecución. */
  prefetch(): void {
    const hu = this.exec.hu();
    const uuid = uuidOf(hu);
    if (uuid && !this.knownHu(hu!.id)) this.prefetched = { uuid, record: this.readRecord(uuid) };
  }

  /** Trae los datos de la HU si solo se conoce su id, con los casos elegidos en la corrida. */
  async completeHu(run?: TestRun): Promise<void> {
    const hu = this.exec.hu();
    const uuid = uuidOf(hu);
    if (!uuid || hu?.detailedTestCases?.length) return;
    const record = await this.readRecord(uuid);
    if (!record) return;
    const complete = huFromRecord(record);
    this.exec.hu.set(run ? huForRun(complete, run) : complete);
  }

  async applyLatest(): Promise<void> {
    const hu = this.exec.hu();
    if (!hu?.id) return;
    const latest = this.knownHu(hu.id) ?? (await this.readFromDatabase(hu)) ?? this.huSync.getLatestHu(hu.id);
    if (latest) await this.apply(latest);
  }

  /** La HU que ya leyó o cambió otra pantalla, si tiene todos sus casos guardados. */
  private knownHu(id: string): HUData | null {
    const known = this.huSync.getLatestHu(id);
    return known?.detailedTestCases?.length && known.detailedTestCases.every((tc) => !!tc.dbId) ? known : null;
  }

  private readRecord(uuid: string): Promise<DbUserStoryWithRelations | null> {
    const ahead = this.prefetched;
    this.prefetched = null;
    return ahead?.uuid === uuid ? ahead.record : this.database.getUserStoryWithTestCases(uuid);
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
    const uuid = hu.dbUuid || execution?.huDbUuid || uuidOf(hu);
    if (!uuid) return null;
    try {
      const record = await this.readRecord(uuid);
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
