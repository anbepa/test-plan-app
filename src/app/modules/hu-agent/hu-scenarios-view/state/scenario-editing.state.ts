import { ChangeDetectorRef, ElementRef, inject } from '@angular/core';
import { DetailedTestCase } from '@domain/models/hu-data.model';
import { ScenariosCoreState } from './scenarios-core.state';
import { logError } from '@shared/utils/log-error';

/** Edición de escenarios y de sus pasos. */
export abstract class ScenarioEditingState extends ScenariosCoreState {
  protected cdr = inject(ChangeDetectorRef);
  private hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  // Modo edicion / refinamiento
  isEditingMode: boolean = false;
  isLoading: boolean = false;
  // Edicion inline de caso
  editingTestCaseIndex: number | null = null;
  private editingBackup: DetailedTestCase | null = null;
  private isCreatingNewCase: boolean = false;
  // Seleccion / eliminacion masiva
  selectedTestCaseIndexes: number[] = [];

  /** Paso que se está arrastrando y posición sobre la que se soltaría. */
  dragStep: { tc: number; index: number } | null = null;
  dropStepIndex: number | null = null;

  editHuScenarios(): void {
    if (!this.hu) return;
    this.isEditingMode = true;
    this.selectedTestCaseIndexes = [];
    this.editingTestCaseIndex = null;
    this.cdr.detectChanges();
  }

  cancelEditingMode(): void {
    this.isEditingMode = false;
    this.selectedTestCaseIndexes = [];
    this.editingTestCaseIndex = null;
    this.editingBackup = null;
    this.isCreatingNewCase = false;
    this.cdr.detectChanges();
  }

  isEditingTestCase(index: number): boolean {
    return this.editingTestCaseIndex === index;
  }

  startEditTestCase(index: number): void {
    if (this.editingTestCaseIndex !== null) return;
    this.editingBackup = this.cloneTestCase(this.hu!.detailedTestCases![index]);
    this.editingTestCaseIndex = index;
    this.cdr.detectChanges();
  }

  /** Un escenario se considera vacio si no tiene titulo ni pasos con accion. */
  private isTestCaseEmpty(tc: DetailedTestCase): boolean {
    const hasTitle = !!tc.title?.trim();
    const hasSteps = (tc.steps || []).some((s) => s.accion?.trim());
    const hasExpected = !!tc.expectedResults?.trim();
    const hasPreconditions = !!tc.preconditions?.trim();
    return !hasTitle && !hasSteps && !hasExpected && !hasPreconditions;
  }

  async saveEditTestCase(index: number): Promise<void> {
    if (!this.hu || !this.hu.detailedTestCases) {
      this.editingTestCaseIndex = null;
      return;
    }

    const wasCreatingNewCase = this.isCreatingNewCase;
    const testCase = this.hu.detailedTestCases[index];

    // ── BUG 3: no permitir guardar un escenario vacio ──
    if (this.isTestCaseEmpty(testCase)) {
      this.toastService.warning('No se puede guardar un escenario vacío. Completa al menos el título o un paso.');
      if (wasCreatingNewCase) {
        // Descartar el caso recien creado para no dejarlo en el listado
        this.hu.detailedTestCases.splice(index, 1);
        this.editingTestCaseIndex = null;
        this.isCreatingNewCase = false;
        this.editingBackup = null;
      }
      // Si NO era nuevo, mantener el modo edicion para que el usuario corrija
      this.cdr.detectChanges();
      return;
    }

    // Ademas exigir titulo (regla minima de negocio)
    if (!testCase.title?.trim()) {
      this.toastService.warning('El escenario debe tener un título para poder guardarse.');
      this.cdr.detectChanges();
      return;
    }

    this.editingTestCaseIndex = null;

    const userStoryId = this.hu?.dbUuid || (this.hu?.id?.length && this.hu.id.length > 20 ? this.hu.id : null);
    if (!userStoryId) {
      this.toastService.error('Error de sistema: ID de HU no válido para guardado');
      return;
    }

    // ── BUG 1: si es un caso nuevo (estaba al inicio), moverlo al FINAL con su consecutivo ──
    let saveIndex = index;
    if (wasCreatingNewCase) {
      const [movedCase] = this.hu.detailedTestCases.splice(index, 1);
      this.hu.detailedTestCases.push(movedCase);
      saveIndex = this.hu.detailedTestCases.length - 1;
    }

    const caseToSave = this.hu.detailedTestCases[saveIndex];

    try {
      // Usar la función optimizada para guardar solo este caso
      const updatedCase = await this.databaseService.saveSingleTestCase(userStoryId, caseToSave);

      // Actualizar el modelo en memoria con el ID (por si era nuevo) y pasos limpios
      this.hu.detailedTestCases[saveIndex] = {
        ...updatedCase,
        steps: (updatedCase.steps || [])
          .filter((s) => s.accion?.trim())
          .map((s, sIdx) => ({ ...s, numero_paso: sIdx + 1 })),
      };

      this.isCreatingNewCase = false;
      this.editingBackup = null;
      this.toastService.success(`Escenario guardado correctamente`);

      // Notificar cambios al resto de la app
      this.huSyncService.publishHuUpdate(this.hu, this.testPlanId, 'viewer');
    } catch (error) {
      logError('Error guardando escenario', error);
      this.toastService.error('Error al guardar el escenario');
    }

    this.cdr.detectChanges();
  }

  cancelEditTestCase(index: number): void {
    if (this.isCreatingNewCase && this.hu?.detailedTestCases) {
      // Caso recien creado y no guardado: eliminarlo del listado
      this.hu.detailedTestCases.splice(index, 1);
    } else if (this.editingBackup && this.hu) {
      this.hu.detailedTestCases![index] = this.cloneTestCase(this.editingBackup);
    }
    this.editingTestCaseIndex = null;
    this.editingBackup = null;
    this.isCreatingNewCase = false;
    this.cdr.detectChanges();
  }

  addNewTestCase(): void {
    if (!this.hu) return;
    if (!this.hu.detailedTestCases) this.hu.detailedTestCases = [];

    // Evitar crear otro caso si ya hay uno en edicion
    if (this.editingTestCaseIndex !== null) return;

    const newTestCase: DetailedTestCase = {
      title: '',
      preconditions: '',
      expectedResults: '',
      steps: [],
      isExpanded: false,
    };

    // BUG 1: insertar al INICIO para evitar el scroll hasta el final.
    // Al guardar se movera al final con su consecutivo.
    this.hu.detailedTestCases.unshift(newTestCase);
    // Ajustar seleccion existente porque todos los indices se desplazan +1
    this.selectedTestCaseIndexes = this.selectedTestCaseIndexes.map((i) => i + 1);
    this.startEditTestCase(0);
    this.isCreatingNewCase = true;
    this.cdr.detectChanges();
  }

  addStepToTestCase(index: number): void {
    const tc = this.hu?.detailedTestCases?.[index];
    if (!tc) return;
    this.insertStepAfter(index, (tc.steps?.length || 0) - 1);
  }

  /**
   * Atajos del editor de pasos:
   * Enter crea un paso debajo · Shift+Enter salto de línea · Alt+↑/↓ mueve el paso ·
   * Retroceso en un paso vacío lo elimina y vuelve al anterior.
   */
  onStepKeydown(event: KeyboardEvent, tcIndex: number, stepIndex: number): void {
    const tc = this.hu?.detailedTestCases?.[tcIndex];
    if (!tc?.steps || event.isComposing) return;

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.insertStepAfter(tcIndex, stepIndex);
    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      this.moveStep(tcIndex, stepIndex, event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'Backspace' && !tc.steps[stepIndex].accion && tc.steps.length > 1) {
      event.preventDefault();
      this.removeStepFromTestCase(tcIndex, stepIndex);
      this.focusStep(tcIndex, Math.max(0, stepIndex - 1));
    }
  }

  private insertStepAfter(tcIndex: number, stepIndex: number): void {
    const tc = this.hu?.detailedTestCases?.[tcIndex];
    if (!tc) return;
    if (!tc.steps) tc.steps = [];
    tc.steps.splice(stepIndex + 1, 0, { numero_paso: 0, accion: '' });
    this.renumberSteps(tc);
    this.cdr.detectChanges();
    this.focusStep(tcIndex, stepIndex + 1);
  }

  /** Mueve un paso `delta` posiciones (−1 sube, +1 baja). */
  moveStep(tcIndex: number, stepIndex: number, delta: number): void {
    this.moveStepTo(tcIndex, stepIndex, stepIndex + delta);
  }

  private moveStepTo(tcIndex: number, from: number, to: number): void {
    const steps = this.hu?.detailedTestCases?.[tcIndex]?.steps;
    if (!steps || from === to || to < 0 || to >= steps.length) return;
    const [moved] = steps.splice(from, 1);
    steps.splice(to, 0, moved);
    this.renumberSteps(this.hu!.detailedTestCases![tcIndex]);
    this.cdr.detectChanges();
    this.focusStep(tcIndex, to);
  }

  // ── Arrastrar y soltar pasos ──
  onStepDragStart(event: DragEvent, tcIndex: number, stepIndex: number): void {
    this.dragStep = { tc: tcIndex, index: stepIndex };
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(stepIndex));
      const row = (event.target as HTMLElement).closest('.step-editor-row');
      if (row) event.dataTransfer.setDragImage(row, 16, 16);
    }
  }

  onStepDragOver(event: DragEvent, tcIndex: number, stepIndex: number): void {
    if (!this.dragStep || this.dragStep.tc !== tcIndex) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dropStepIndex = stepIndex;
  }

  onStepDrop(event: DragEvent, tcIndex: number, stepIndex: number): void {
    if (!this.dragStep || this.dragStep.tc !== tcIndex) return;
    event.preventDefault();
    const from = this.dragStep.index;
    this.onStepDragEnd();
    this.moveStepTo(tcIndex, from, stepIndex);
  }

  onStepDragEnd(): void {
    this.dragStep = null;
    this.dropStepIndex = null;
  }

  /** Indicador de dónde caerá el paso arrastrado: 'above' | 'below' | null. */
  stepDropPosition(tcIndex: number, stepIndex: number): 'above' | 'below' | null {
    if (!this.dragStep || this.dragStep.tc !== tcIndex || this.dropStepIndex !== stepIndex) return null;
    if (this.dragStep.index === stepIndex) return null;
    return this.dragStep.index > stepIndex ? 'above' : 'below';
  }

  /** Enfoca el textarea de un paso y deja el cursor al final. */
  private focusStep(tcIndex: number, stepIndex: number): void {
    setTimeout(() => {
      const fields = this.hostRef.nativeElement.querySelectorAll<HTMLTextAreaElement>(
        `.steps-editor[data-tc-index="${tcIndex}"] .step-textarea`,
      );
      const field = fields[stepIndex];
      if (!field) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }

  removeStepFromTestCase(caseIndex: number, stepIndex: number): void {
    if (!this.hu || !this.hu.detailedTestCases) return;
    const tc = this.hu.detailedTestCases[caseIndex];
    if (tc.steps) {
      tc.steps.splice(stepIndex, 1);
      if (!tc.steps.length) {
        tc.steps.push({ numero_paso: 1, accion: '' });
      }
      this.renumberSteps(tc);
      this.cdr.detectChanges();
    }
  }
}
