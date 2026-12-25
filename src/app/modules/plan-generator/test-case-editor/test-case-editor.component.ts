import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  computed,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TestCaseStep } from '@domain/models/hu-data.model';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { focusAfterRender } from '@shared/utils/focus-after-render';
import { moveStep, renumberSteps } from '@shared/utils/test-case-steps';
import { EditableCase } from './editable-case';

/** Lugar de un paso: su caso y su posición. */
interface StepPlace {
  tcIndex: number;
  stepIndex: number;
}

type Deletion = { type: 'all' } | { type: 'case'; tcIndex: number } | ({ type: 'step' } & StepPlace);

const DELETION_TEXTS: Record<Deletion['type'], { title: string; message: string }> = {
  all: {
    title: 'Eliminar todos los casos de prueba',
    message: '¿Estás seguro de eliminar TODOS los casos de prueba? Esta acción no se puede deshacer.',
  },
  case: {
    title: 'Eliminar caso de prueba',
    message: '¿Estás seguro de eliminar este caso de prueba? Esta acción no se puede deshacer.',
  },
  step: {
    title: 'Eliminar paso',
    message: '¿Estás seguro de eliminar este paso del caso de prueba? Esta acción no se puede deshacer.',
  },
};

/** Edición de los casos generados y refinamiento con IA. */
@Component({
  selector: 'app-test-case-editor',
  templateUrl: './test-case-editor.component.html',
  styleUrls: [
    './styles/fields.scss',
    './styles/ai-actions.scss',
    './styles/sections.scss',
    './styles/case-cards.scss',
    './styles/steps.scss',
    './styles/responsive-loading.scss',
  ],
  imports: [ClickBoundaryDirective, FormsModule, ConfirmationModalComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TestCaseEditorComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly testCases = model<EditableCase[]>([]);
  /** Indicaciones adicionales para refinar con IA. */
  readonly refinementContext = model('');
  readonly isRefining = input(false);
  readonly refineWithAI = output<void>();

  /** Lo que se va a eliminar si el usuario confirma. */
  protected readonly deletion = signal<Deletion | null>(null);
  protected readonly deletionText = computed(() => DELETION_TEXTS[this.deletion()?.type ?? 'case']);

  protected readonly dragged = signal<StepPlace | null>(null);
  protected readonly dragOver = signal<StepPlace | null>(null);

  // ── Casos ──

  protected toggle(tcIndex: number): void {
    this.expandOnly(this.testCases()[tcIndex].isExpanded ? -1 : tcIndex);
  }

  protected patch(tcIndex: number, change: Partial<EditableCase>): void {
    this.testCases.update((cases) => cases.map((tc, index) => (index === tcIndex ? { ...tc, ...change } : tc)));
  }

  protected addCase(): void {
    this.testCases.update((cases) => [
      ...cases,
      { title: 'Nuevo Caso de Prueba', preconditions: '', steps: [], expectedResults: '' },
    ]);
    this.expandOnly(this.testCases().length - 1);
  }

  /** Se ve un solo caso desplegado a la vez. */
  private expandOnly(tcIndex: number): void {
    this.testCases.update((cases) => cases.map((tc, index) => ({ ...tc, isExpanded: index === tcIndex })));
  }

  // ── Pasos ──

  protected setStep(tcIndex: number, stepIndex: number, accion: string): void {
    this.updateSteps(tcIndex, (steps) => steps.map((step, i) => (i === stepIndex ? { ...step, accion } : step)));
  }

  protected addStep(tcIndex: number): void {
    this.updateSteps(tcIndex, (steps) => [...steps, { numero_paso: steps.length + 1, accion: '' }]);
    // Solo se ve el caso desplegado: su último paso es el nuevo.
    focusAfterRender(this.injector, () =>
      Array.from(
        this.host.nativeElement.querySelectorAll<HTMLTextAreaElement>('[data-testid="case-input-step-action"]'),
      ).at(-1),
    );
  }

  private updateSteps(tcIndex: number, change: (steps: TestCaseStep[]) => TestCaseStep[]): void {
    this.patch(tcIndex, { steps: change(this.testCases()[tcIndex].steps ?? []) });
  }

  // ── Arrastrar pasos dentro de su caso ──

  protected isStep(place: StepPlace | null, tcIndex: number, stepIndex: number): boolean {
    return place?.tcIndex === tcIndex && place.stepIndex === stepIndex;
  }

  protected startDrag(event: DragEvent, tcIndex: number, stepIndex: number): void {
    this.dragged.set({ tcIndex, stepIndex });
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  protected moveOver(event: DragEvent, tcIndex: number, stepIndex: number): void {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (!this.isStep(this.dragOver(), tcIndex, stepIndex)) this.dragOver.set({ tcIndex, stepIndex });
  }

  protected leave(event: DragEvent): void {
    const row = event.currentTarget as HTMLElement;
    if (!row.contains(event.relatedTarget as Node | null)) this.dragOver.set(null);
  }

  protected drop(event: DragEvent, tcIndex: number, stepIndex: number): void {
    event.preventDefault();
    event.stopPropagation();
    const dragged = this.dragged();
    this.endDrag();
    if (dragged?.tcIndex !== tcIndex || dragged.stepIndex === stepIndex) return;
    this.updateSteps(tcIndex, (steps) => moveStep(steps, dragged.stepIndex, stepIndex));
  }

  protected endDrag(): void {
    this.dragged.set(null);
    this.dragOver.set(null);
  }

  // ── Eliminar ──

  protected confirmDeletion(): void {
    const deletion = this.deletion();
    this.deletion.set(null);
    if (deletion?.type === 'all') this.testCases.set([]);
    if (deletion?.type === 'case') {
      this.testCases.update((cases) => cases.filter((_, index) => index !== deletion.tcIndex));
    }
    if (deletion?.type === 'step') {
      this.updateSteps(deletion.tcIndex, (steps) => renumberSteps(steps.filter((_, i) => i !== deletion.stepIndex)));
    }
  }
}
