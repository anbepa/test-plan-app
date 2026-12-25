import { ElementRef, Injectable, Injector, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { DetailedTestCase, TestCaseStep } from '@domain/models/hu-data.model';
import { focusAfterRender } from '@shared/utils/focus-after-render';
import { cloneCase, insertStep, moveStep, removeStep } from '@shared/utils/test-case-steps';
import { ScenariosStore } from './scenarios.store';

/** Lugar de un caso nuevo: todavía no está en la matriz. */
const NEW_CASE = -1;

/** Edición de la matriz: se trabaja sobre una copia del caso y la HU solo cambia al guardar. */
@Injectable()
export class ScenarioEditingStore {
  private readonly scenarios = inject(ScenariosStore);
  private readonly toast = inject(ToastService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly isOpen = signal(false);
  readonly draft = signal<DetailedTestCase | null>(null);
  private readonly draftIndex = signal(NEW_CASE);

  /** Filas de la tabla: la que se edita muestra su copia y un caso nuevo va de primero, sin tener que bajar. */
  readonly rows = computed(() => {
    const draft = this.draft();
    const rows = this.scenarios.cases().map((tc, index) => {
      const editing = !!draft && index === this.draftIndex();
      return { tc: editing ? draft : tc, index, editing };
    });
    return draft && this.draftIndex() === NEW_CASE ? [{ tc: draft, index: NEW_CASE, editing: true }, ...rows] : rows;
  });

  /** Paso que se está arrastrando y posición sobre la que se soltaría. */
  readonly draggedStep = signal<number | null>(null);
  private readonly dropStep = signal<number | null>(null);

  open(): void {
    this.isOpen.set(true);
    this.cancel();
  }

  close(): void {
    this.isOpen.set(false);
    this.cancel();
  }

  edit(index: number): void {
    if (this.draft()) return;
    this.draftIndex.set(index);
    this.draft.set(cloneCase(this.scenarios.cases()[index]));
  }

  addCase(): void {
    if (this.draft()) return;
    this.draftIndex.set(NEW_CASE);
    this.draft.set({ title: '', preconditions: '', expectedResults: '', steps: [] });
  }

  cancel(): void {
    this.draft.set(null);
  }

  async save(): Promise<void> {
    const draft = this.draft();
    if (!draft) return;
    const isNew = this.draftIndex() === NEW_CASE;
    if (isEmpty(draft)) {
      this.toast.warning('No se puede guardar un escenario vacío. Completa al menos el título o un paso.');
      // Uno nuevo se descarta; en uno existente se sigue editando para corregirlo.
      if (isNew) this.cancel();
      return;
    }
    if (!draft.title?.trim()) {
      this.toast.warning('El escenario debe tener un título para poder guardarse.');
      return;
    }
    const index = isNew ? this.scenarios.cases().length : this.draftIndex();
    this.cancel();
    await this.scenarios.saveCase(index, draft);
  }

  /**
   * Se quitan casos de la matriz: la edición sigue en su caso o termina si era uno de ellos.
   * Devuelve cómo deshacerlo, por si no se pudo guardar.
   */
  casesRemoved(removed: number[]): () => void {
    const index = this.draftIndex();
    const draft = this.draft();
    if (removed.includes(index)) this.cancel();
    this.draftIndex.set(index - removed.filter((other) => other < index).length);
    return () => {
      this.draftIndex.set(index);
      this.draft.update((current) => current ?? draft);
    };
  }

  patch(change: Partial<DetailedTestCase>): void {
    this.draft.update((draft) => draft && { ...draft, ...change });
  }

  // ── Pasos ──

  private get steps(): TestCaseStep[] {
    return this.draft()?.steps ?? [];
  }

  setStep(index: number, accion: string): void {
    this.patch({ steps: this.steps.map((step, i) => (i === index ? { ...step, accion } : step)) });
  }

  addStep(after = this.steps.length - 1): void {
    this.patch({ steps: insertStep(this.steps, after + 1) });
    this.focusStep(after + 1);
  }

  removeStep(index: number): void {
    this.patch({ steps: removeStep(this.steps, index) });
  }

  moveStep(from: number, to: number): void {
    if (from === to || to < 0 || to >= this.steps.length) return;
    this.patch({ steps: moveStep(this.steps, from, to) });
    this.focusStep(to);
  }

  /**
   * Atajos del editor de pasos:
   * Enter crea un paso debajo · Shift+Enter salto de línea · Alt+↑/↓ mueve el paso ·
   * Retroceso en un paso vacío lo elimina y vuelve al anterior.
   */
  onStepKeydown(event: KeyboardEvent, index: number): void {
    if (event.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.addStep(index);
    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      this.moveStep(index, event.key === 'ArrowUp' ? index - 1 : index + 1);
    } else if (event.key === 'Backspace' && !this.steps[index].accion && this.steps.length > 1) {
      event.preventDefault();
      this.removeStep(index);
      this.focusStep(Math.max(0, index - 1));
    }
  }

  onDragStart(event: DragEvent, index: number): void {
    this.draggedStep.set(index);
    if (!event.dataTransfer) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
    const row = (event.target as HTMLElement).closest('.step-editor-row');
    if (row) event.dataTransfer.setDragImage(row, 16, 16);
  }

  onDragOver(event: DragEvent, index: number): void {
    if (this.draggedStep() === null) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropStep.set(index);
  }

  onDrop(event: DragEvent, index: number): void {
    const from = this.draggedStep();
    if (from === null) return;
    event.preventDefault();
    this.onDragEnd();
    this.moveStep(from, index);
  }

  onDragEnd(): void {
    this.draggedStep.set(null);
    this.dropStep.set(null);
  }

  /** Dónde caerá el paso arrastrado respecto a este: encima, debajo o en otro lugar (`null`). */
  dropPosition(index: number): 'above' | 'below' | null {
    const from = this.draggedStep();
    if (from === null || from === index || this.dropStep() !== index) return null;
    return from > index ? 'above' : 'below';
  }

  private focusStep(index: number): void {
    focusAfterRender(
      this.injector,
      () => this.host.nativeElement.querySelectorAll<HTMLTextAreaElement>('.steps-editor .step-textarea')[index],
    );
  }
}

function isEmpty(tc: DetailedTestCase): boolean {
  const texts = [tc.title, tc.expectedResults, tc.preconditions, ...(tc.steps || []).map((step) => step.accion)];
  return texts.every((text) => !text?.trim());
}
