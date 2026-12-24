import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ToastService } from '@core/services/toast.service';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import { describeError } from '@shared/utils/error-message';

/** Lista de células que se elige al crear un plan. */
@Injectable()
export class CellsStore {
  private readonly toastService = inject(ToastService);
  private readonly cellsConfigService = inject(CellsConfigService);
  private readonly cellsDestroyRef = inject(DestroyRef);

  readonly isResetCellsConfirmOpen = signal(false);

  readonly cellRows = signal<string[]>([]);
  readonly savingCells = signal(false);
  readonly cellsInfoMessage = signal<string | null>(null);
  readonly cellsErrorMessage = signal<string | null>(null);

  readonly hasCellRows = computed(() => this.cellRows().length > 0);

  loadCellsConfig(): void {
    const cells = this.cellsConfigService.getCurrent();
    this.cellRows.set(cells.length ? [...cells] : this.cellsConfigService.getDefaults());
    // Refrescar cuando el servicio actualice (login / carga desde BD).
    this.cellsConfigService.cells$.pipe(takeUntilDestroyed(this.cellsDestroyRef)).subscribe((list) => {
      // Solo reflejamos cambios externos si el usuario no está editando manualmente.
      if (!this.savingCells()) {
        this.cellRows.set(list.length ? [...list] : this.cellsConfigService.getDefaults());
      }
    });
  }

  addCellRow(): void {
    this.cellRows.set([...this.cellRows(), '']);
  }

  updateCellRow(index: number, name: string): void {
    this.cellRows.set(this.cellRows().map((cell, i) => (i === index ? name : cell)));
  }

  removeCellRow(index: number): void {
    this.cellRows.set(this.cellRows().filter((_, i) => i !== index));
    if (this.cellRows().length === 0) {
      this.addCellRow();
    }
  }

  private normalizeCellRows(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of this.cellRows()) {
      const value = (raw || '').trim();
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
    }
    return out;
  }

  saveCellsConfig(): void {
    this.cellsInfoMessage.set(null);
    this.cellsErrorMessage.set(null);

    const cells = this.normalizeCellRows();
    if (!cells.length) {
      this.cellsErrorMessage.set('Debes definir al menos una célula.');
      return;
    }

    this.savingCells.set(true);
    this.cellsConfigService
      .saveForCurrentUser(cells)
      .then((saved) => {
        this.cellRows.set([...saved]);
        this.cellsInfoMessage.set('Lista de células guardada correctamente.');
        this.toastService.success('Nombre Célula actualizado.');
      })
      .catch((error: unknown) => {
        this.cellsErrorMessage.set(describeError(error, 'No se pudo guardar la lista de células.'));
        this.toastService.error(this.cellsErrorMessage()!);
      })
      .finally(() => {
        this.savingCells.set(false);
      });
  }

  openResetCellsConfirm(): void {
    this.isResetCellsConfirmOpen.set(true);
  }

  confirmResetCells(): void {
    this.isResetCellsConfirmOpen.set(false);
    this.resetCellsConfig();
  }

  resetCellsConfig(): void {
    this.cellsInfoMessage.set(null);
    this.cellsErrorMessage.set(null);

    this.savingCells.set(true);
    this.cellsConfigService
      .resetForCurrentUser()
      .then((defaults) => {
        this.cellRows.set([...defaults]);
        this.cellsInfoMessage.set('Lista restaurada a los valores por defecto.');
        this.toastService.success('Nombre Célula restaurado.');
      })
      .catch((error: unknown) => {
        this.cellsErrorMessage.set(describeError(error, 'No se pudo restaurar la lista de células.'));
        this.toastService.error(this.cellsErrorMessage()!);
      })
      .finally(() => {
        this.savingCells.set(false);
      });
  }
}
