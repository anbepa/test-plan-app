import { Injectable, computed, inject, signal } from '@angular/core';
import { ScenarioEditingStore } from './scenario-editing.store';
import { ScenariosStore } from './scenarios.store';

/** Casos marcados en la matriz y su eliminación, con confirmación. */
@Injectable()
export class ScenarioSelectionStore {
  private readonly scenarios = inject(ScenariosStore);
  private readonly editing = inject(ScenarioEditingStore);

  /** Lugar en la matriz de cada caso marcado. */
  readonly selected = signal<number[]>([]);
  readonly allSelected = computed(() => {
    const total = this.scenarios.cases().length;
    return total > 0 && this.selected().length === total;
  });

  readonly showDeleteModal = signal(false);
  readonly deleteMessage = computed(
    () => `¿Estás seguro de que deseas eliminar ${this.selected().length} caso(s) de prueba?`,
  );

  toggle(index: number, checked: boolean): void {
    this.selected.update((selected) => [...selected.filter((i) => i !== index), ...(checked ? [index] : [])]);
  }

  toggleAll(checked: boolean): void {
    this.selected.set(checked ? this.scenarios.cases().map((_, index) => index) : []);
  }

  clear(): void {
    this.selected.set([]);
  }

  askToDelete(): void {
    if (this.selected().length) this.showDeleteModal.set(true);
  }

  cancelDelete(): void {
    this.showDeleteModal.set(false);
  }

  async confirmDelete(): Promise<void> {
    const removed = this.selected();
    this.showDeleteModal.set(false);
    this.clear();
    const undo = this.editing.casesRemoved(removed);
    const saved = await this.scenarios.saveAll(
      this.scenarios.cases().filter((_, index) => !removed.includes(index)),
      removed.length === 1
        ? 'Escenario eliminado correctamente'
        : `${removed.length} escenarios eliminados correctamente`,
    );
    if (saved) return;
    undo();
    this.selected.set(removed);
  }
}
