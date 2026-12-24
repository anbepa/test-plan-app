import { ElementRef, Injectable, Injector, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { DetailedTestCase, TestCaseStep } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { focusAfterRender } from '@shared/utils/focus-after-render';
import { logError } from '@shared/utils/log-error';
import { cloneCase, filledSteps, insertStep, removeStep } from '@shared/utils/test-case-steps';
import { RefinerStore } from './refiner.store';

/** Lugar de un caso nuevo: todavía no está en la lista. */
const NEW_CASE = -1;

/** Edición y eliminación de los casos en el editor. Se edita una copia: la HU cambia al guardar. */
@Injectable()
export class RefinerCasesStore {
  private readonly refiner = inject(RefinerStore);
  private readonly database = inject(DatabaseService);
  private readonly toast = inject(ToastService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly draft = signal<DetailedTestCase | null>(null);
  private readonly draftIndex = signal(NEW_CASE);
  readonly selected = signal<number[]>([]);
  private readonly toDelete = signal<number[]>([]);

  /** Filas de la tabla: la que se edita muestra su copia y un caso nuevo va de primero. */
  readonly rows = computed(() => {
    const draft = this.draft();
    const rows = this.refiner.cases().map((tc, index) => {
      const editing = !!draft && index === this.draftIndex();
      return { tc: editing ? draft : tc, index, editing };
    });
    return draft && this.draftIndex() === NEW_CASE ? [{ tc: draft, index: NEW_CASE, editing: true }, ...rows] : rows;
  });

  readonly allSelected = computed(() => {
    const total = this.refiner.cases().length;
    return total > 0 && this.selected().length === total;
  });

  readonly showDeleteModal = computed(() => this.toDelete().length > 0);
  readonly deleteTitle = computed(() =>
    this.toDelete().length > 1 ? 'Eliminar Casos de Prueba' : 'Eliminar Caso de Prueba',
  );
  readonly deleteMessage = computed(() => {
    const [first, ...others] = this.toDelete();
    if (others.length) return `¿Eliminar ${others.length + 1} casos de prueba seleccionados?`;
    return `¿Eliminar el caso "${this.refiner.cases()[first]?.title || 'Sin título'}"?`;
  });

  // ── Edición ──

  edit(index: number): void {
    this.draftIndex.set(index);
    this.draft.set(cloneCase(this.refiner.cases()[index]));
  }

  addCase(): void {
    this.selected.set([]);
    this.draftIndex.set(NEW_CASE);
    this.draft.set({
      title: 'Nuevo caso de prueba',
      preconditions: '',
      steps: insertStep([], 0),
      expectedResults: '',
    });
  }

  cancel(): void {
    this.draft.set(null);
  }

  patch(change: Partial<DetailedTestCase>): void {
    this.draft.update((draft) => draft && { ...draft, ...change });
  }

  /** Guarda el caso en edición; si la base de datos falla, la lista vuelve a quedar como estaba. */
  async save(): Promise<void> {
    const draft = this.draft();
    if (!draft) return;
    const previous = this.refiner.cases();
    const isNew = this.draftIndex() === NEW_CASE;
    const index = isNew ? 0 : this.draftIndex();
    const testCase = completeCase(draft, index);
    const cases = isNew ? [testCase, ...previous] : previous.map((tc, i) => (i === index ? testCase : tc));
    this.cancel();
    this.refiner.setCases(cases);
    try {
      const storyId = this.refiner.savedStoryId;
      if (storyId) {
        const saved = await this.database.saveSingleTestCase(storyId, testCase, index);
        this.refiner.setCases(cases.map((tc) => (tc === testCase ? { ...tc, dbId: saved.dbId } : tc)));
        this.toast.success('Caso actualizado y guardado de forma optimizada');
      } else {
        if (!(await this.refiner.saveAll(cases))) throw new Error('No se pudo guardar la HU con sus casos');
        this.toast.success('Caso actualizado y guardado junto con la HU');
      }
    } catch (error) {
      logError('Error al guardar el escenario', error);
      this.refiner.setCases(previous);
      this.toast.error('No se pudo guardar la edición en base de datos. Se restauró la versión anterior.');
    }
  }

  // ── Pasos ──

  private get steps(): TestCaseStep[] {
    return this.draft()?.steps ?? [];
  }

  setStep(index: number, accion: string): void {
    this.patch({ steps: this.steps.map((step, i) => (i === index ? { ...step, accion } : step)) });
  }

  /** Agrega un paso al final o, si el último está vacío, lleva allí el cursor. */
  addStep(event?: Event): void {
    event?.preventDefault();
    const last = this.steps.at(-1);
    if (!last || last.accion.trim()) this.patch({ steps: insertStep(this.steps, this.steps.length) });
    focusAfterRender(this.injector, () =>
      Array.from(this.host.nativeElement.querySelectorAll<HTMLTextAreaElement>('.steps-editor .step-textarea')).at(-1),
    );
  }

  removeStep(index: number): void {
    this.patch({ steps: removeStep(this.steps, index) });
  }

  // ── Selección y eliminación ──

  toggle(index: number, checked: boolean): void {
    this.selected.update((selected) => [...selected.filter((i) => i !== index), ...(checked ? [index] : [])]);
  }

  toggleAll(checked: boolean): void {
    this.selected.set(checked ? this.refiner.cases().map((_, index) => index) : []);
  }

  askToDelete(indexes: number[]): void {
    this.toDelete.set(indexes);
  }

  cancelDelete(): void {
    this.toDelete.set([]);
  }

  async confirmDelete(): Promise<void> {
    const removed = this.toDelete();
    if (!removed.length) return;
    const previous = this.refiner.cases();
    const selected = this.selected();
    this.cancelDelete();
    this.selected.set([]);
    if (removed.includes(this.draftIndex())) this.cancel();
    this.draftIndex.update((index) => index - removed.filter((other) => other < index).length);

    const one = removed.length === 1;
    if (await this.refiner.saveAll(previous.filter((_, index) => !removed.includes(index)))) {
      this.toast.success(
        one
          ? 'Caso de prueba eliminado y guardado en base de datos'
          : `${removed.length} casos de prueba eliminados y guardados en base de datos`,
      );
      return;
    }
    this.cancel();
    this.refiner.setCases(previous);
    this.selected.set(selected);
    this.toast.error(
      one
        ? 'No se pudo guardar la eliminación en base de datos. Se restauró el caso.'
        : 'No se pudo guardar la eliminación en base de datos. Se restauraron los casos.',
    );
  }
}

/** El caso listo para guardar: textos sin espacios sobrantes y con título y al menos un paso. */
function completeCase(tc: DetailedTestCase, index: number): DetailedTestCase {
  const steps = filledSteps(tc.steps).map((step) => ({ ...step, accion: step.accion.trim() }));
  return {
    ...tc,
    title: (tc.title || '').trim() || `Caso de prueba ${index + 1}`,
    preconditions: (tc.preconditions || '').trim(),
    expectedResults: (tc.expectedResults || '').trim(),
    steps: steps.length ? steps : [{ numero_paso: 1, accion: 'Paso 1' }],
  };
}
