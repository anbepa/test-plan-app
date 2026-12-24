import { DetailedTestCase, TestCaseStep } from '@domain/models/hu-data.model';
import { RefinerPersistenceState } from './refiner-persistence.state';
import { logError } from '@shared/utils/log-error';

/** Edición de los casos en el editor: selección, pasos, crear, guardar y eliminar con confirmación. */
export abstract class RefinerCasesState extends RefinerPersistenceState {
  editingTestCaseIndex: number | null = null;
  openActionsMenuIndex: number | null = null;
  private editingBackup: DetailedTestCase | null = null;
  private isCreatingNewCase: boolean = false;
  isDeleteModalOpen: boolean = false;
  deleteModalTitle: string = 'Eliminar Caso de Prueba';
  deleteModalMessage: string = '';
  selectedTestCaseIndexes: number[] = [];
  private pendingDeleteTestCaseIndexes: number[] = [];
  private lastStepAddAt = new Map<number, number>();

  isEditingTestCase(index: number): boolean {
    return this.editingTestCaseIndex === index;
  }

  isTestCaseSelected(index: number): boolean {
    return this.selectedTestCaseIndexes.includes(index);
  }

  areAllTestCasesSelected(): boolean {
    const total = this.hu?.detailedTestCases?.length || 0;
    return total > 0 && this.selectedTestCaseIndexes.length === total;
  }

  onTestCaseSelectionChange(index: number, checked: boolean): void {
    if (checked) {
      if (!this.selectedTestCaseIndexes.includes(index)) {
        this.selectedTestCaseIndexes = [...this.selectedTestCaseIndexes, index].sort((a, b) => a - b);
      }
      return;
    }

    this.selectedTestCaseIndexes = this.selectedTestCaseIndexes.filter((i) => i !== index);
  }

  onToggleSelectAllTestCases(checked: boolean): void {
    const total = this.hu?.detailedTestCases?.length || 0;
    this.selectedTestCaseIndexes = checked ? Array.from({ length: total }, (_, index) => index) : [];
  }

  openEditTestCase(index: number): void {
    if (!this.hu?.detailedTestCases || !this.hu.detailedTestCases[index]) return;
    this.openActionsMenuIndex = null;
    this.editingTestCaseIndex = index;
    this.isCreatingNewCase = false;
    this.editingBackup = this.cloneTestCase(this.hu.detailedTestCases[index]);
  }

  async saveEditTestCase(index: number): Promise<void> {
    if (!this.hu?.detailedTestCases || !this.hu.detailedTestCases[index]) return;

    const snapshotBeforeSave = this.hu.detailedTestCases.map((tc) => this.cloneTestCase(tc));

    const testCase = this.hu.detailedTestCases[index];
    testCase.steps = (testCase.steps || [])
      .map((step, stepIndex) => ({
        ...step,
        numero_paso: stepIndex + 1,
        accion: (step.accion || '').trim(),
      }))
      .filter((step) => step.accion.length > 0);

    if (!testCase.steps.length) {
      testCase.steps = [{ numero_paso: 1, accion: 'Paso 1' }];
    }

    testCase.title = (testCase.title || '').trim() || `Caso de prueba ${index + 1}`;
    testCase.preconditions = (testCase.preconditions || '').trim();
    testCase.expectedResults = (testCase.expectedResults || '').trim();

    this.editingTestCaseIndex = null;
    this.openActionsMenuIndex = null;
    this.editingBackup = null;
    this.isCreatingNewCase = false;

    // Refresca de inmediato en UI
    this.cdr.detectChanges();

    try {
      const storyId = this.userStoryDbId || this.hu.dbUuid;

      // Si la HU ya existe en BD, usamos el guardado optimizado individual
      if (storyId && storyId.length > 20) {
        const updatedCase = await this.databaseService.saveSingleTestCase(storyId, testCase, index);
        testCase.dbId = updatedCase.dbId;
        this.toastService.success('Caso actualizado y guardado de forma optimizada');
      } else {
        // Fallback: Si la HU es nueva, guardamos todo junto
        const saved = await this.saveData();
        if (!saved) throw new Error('Falló el guardado masivo de fallback');
        this.toastService.success('Caso actualizado y guardado junto con la HU');
      }
    } catch (error) {
      logError('Error guardando escenario', error);
      // Rollback local si falla persistencia
      this.hu.detailedTestCases = snapshotBeforeSave;
      this.cdr.detectChanges();
      this.toastService.error('No se pudo guardar la edición en base de datos. Se restauró la versión anterior.');
    }
  }

  cancelEditTestCase(index: number): void {
    if (!this.hu?.detailedTestCases) return;

    if (this.isCreatingNewCase) {
      this.hu.detailedTestCases.splice(index, 1);
    } else if (this.editingBackup) {
      this.hu.detailedTestCases[index] = this.cloneTestCase(this.editingBackup);
    }

    this.editingTestCaseIndex = null;
    this.openActionsMenuIndex = null;
    this.editingBackup = null;
    this.isCreatingNewCase = false;
  }

  addNewTestCase(): void {
    if (!this.hu) return;

    if (!this.hu.detailedTestCases) {
      this.hu.detailedTestCases = [];
    }

    const newCase: DetailedTestCase = {
      title: 'Nuevo caso de prueba',
      preconditions: '',
      steps: [{ numero_paso: 1, accion: '' }],
      expectedResults: '',
    };

    this.hu.detailedTestCases.unshift(newCase);
    this.editingTestCaseIndex = 0;
    this.editingBackup = null;
    this.isCreatingNewCase = true;
    this.selectedTestCaseIndexes = [];
  }

  requestDeleteTestCase(index: number): void {
    if (!this.hu?.detailedTestCases || index < 0 || index >= this.hu.detailedTestCases.length) return;

    const testCase = this.hu.detailedTestCases[index];
    this.pendingDeleteTestCaseIndexes = [index];
    this.deleteModalTitle = 'Eliminar Caso de Prueba';
    this.deleteModalMessage = `¿Eliminar el caso "${testCase.title || 'Sin título'}"?`;
    this.isDeleteModalOpen = true;
  }

  requestDeleteSelectedTestCases(): void {
    if (!this.hu?.detailedTestCases?.length || this.selectedTestCaseIndexes.length === 0) return;

    this.pendingDeleteTestCaseIndexes = [...this.selectedTestCaseIndexes].sort((a, b) => a - b);
    this.deleteModalTitle = 'Eliminar Casos de Prueba';
    this.deleteModalMessage =
      this.pendingDeleteTestCaseIndexes.length === 1
        ? `¿Eliminar el caso "${this.hu.detailedTestCases[this.pendingDeleteTestCaseIndexes[0]]?.title || 'Sin título'}"?`
        : `¿Eliminar ${this.pendingDeleteTestCaseIndexes.length} casos de prueba seleccionados?`;
    this.isDeleteModalOpen = true;
  }

  async onConfirmDeleteTestCase(): Promise<void> {
    if (!this.hu?.detailedTestCases || this.pendingDeleteTestCaseIndexes.length === 0) {
      this.onCancelDeleteTestCase();
      return;
    }

    const indexes = [...this.pendingDeleteTestCaseIndexes]
      .filter((index) => index >= 0 && index < this.hu!.detailedTestCases!.length)
      .sort((a, b) => b - a);

    if (indexes.length === 0) {
      this.onCancelDeleteTestCase();
      return;
    }

    const snapshotBeforeDelete = this.hu.detailedTestCases.map((tc) => this.cloneTestCase(tc));
    const previousSelectedIndexes = [...this.selectedTestCaseIndexes];

    indexes.forEach((index) => {
      this.hu!.detailedTestCases!.splice(index, 1);
    });

    // Refresca de inmediato la vista (eliminación en línea)
    this.cdr.detectChanges();

    if (this.editingTestCaseIndex !== null && indexes.includes(this.editingTestCaseIndex)) {
      this.editingTestCaseIndex = null;
      this.editingBackup = null;
      this.isCreatingNewCase = false;
    } else if (this.editingTestCaseIndex !== null) {
      const removedBeforeEditing = indexes.filter((index) => index < this.editingTestCaseIndex!).length;
      this.editingTestCaseIndex = this.editingTestCaseIndex - removedBeforeEditing;
    }

    this.selectedTestCaseIndexes = [];

    this.onCancelDeleteTestCase();

    const saved = await this.saveData();
    if (saved) {
      this.toastService.success(
        indexes.length === 1
          ? 'Caso de prueba eliminado y guardado en base de datos'
          : `${indexes.length} casos de prueba eliminados y guardados en base de datos`,
      );
      return;
    }

    // Rollback local si falla persistencia
    this.hu.detailedTestCases = snapshotBeforeDelete;
    this.selectedTestCaseIndexes = previousSelectedIndexes;
    this.cdr.detectChanges();
    this.toastService.error(
      indexes.length === 1
        ? 'No se pudo guardar la eliminación en base de datos. Se restauró el caso.'
        : 'No se pudo guardar la eliminación en base de datos. Se restauraron los casos.',
    );
  }

  onCancelDeleteTestCase(): void {
    this.isDeleteModalOpen = false;
    this.deleteModalTitle = 'Eliminar Caso de Prueba';
    this.pendingDeleteTestCaseIndexes = [];
    this.deleteModalMessage = '';
  }

  addStepToTestCase(testCaseIndex: number): void {
    const testCase = this.hu?.detailedTestCases?.[testCaseIndex];
    if (!testCase) return;

    const now = Date.now();
    const lastAddAt = this.lastStepAddAt.get(testCaseIndex) ?? 0;
    if (now - lastAddAt < 250) return;
    this.lastStepAddAt.set(testCaseIndex, now);

    if (!testCase.steps) testCase.steps = [];

    const lastStep = testCase.steps[testCase.steps.length - 1];
    if (lastStep && !(lastStep.accion || '').trim()) {
      this.focusLastStepTextarea(testCaseIndex);
      return;
    }

    testCase.steps.push({ numero_paso: testCase.steps.length + 1, accion: '' });

    this.focusLastStepTextarea(testCaseIndex);
  }

  private focusLastStepTextarea(testCaseIndex: number): void {
    setTimeout(() => {
      const container = document.querySelector(`[data-tc-index="${testCaseIndex}"]`);
      const textareas = container?.querySelectorAll('.step-textarea');
      const last = textareas?.[textareas.length - 1] as HTMLTextAreaElement | undefined;
      last?.focus();
    }, 30);
  }

  onStepEnter(event: Event, testCaseIndex: number, _stepIndex: number): void {
    event.preventDefault();
    this.addStepToTestCase(testCaseIndex);
  }

  removeStepFromTestCase(testCaseIndex: number, stepIndex: number): void {
    const testCase = this.hu?.detailedTestCases?.[testCaseIndex];
    if (!testCase?.steps) return;

    testCase.steps.splice(stepIndex, 1);
    if (!testCase.steps.length) testCase.steps.push({ numero_paso: 1, accion: '' });

    testCase.steps.forEach((step, idx) => {
      step.numero_paso = idx + 1;
    });
  }

  private cloneTestCase(testCase: DetailedTestCase): DetailedTestCase {
    return {
      ...testCase,
      steps: (testCase.steps || []).map((step: TestCaseStep) => ({ ...step })),
    };
  }
}
