import { Directive } from '@angular/core';
import { TestCaseStep } from '@shared/models/hu-data.model';
import { UIDetailedTestCase as EditorUIDetailedTestCase } from '../../test-case-editor/test-case-editor.component';
import { UIDetailedTestCase } from './generator.types';
import { CaseGenerationState } from './case-generation.state';

/** Edición de los casos generados: desplegar, agregar, eliminar y reordenar pasos. */
@Directive()
export abstract class CaseEditingState extends CaseGenerationState {
  draggedTestCaseStep: TestCaseStep | null = null;
  dragOverTestCaseStepId: string | null = null;

  toggleTestCaseExpansion(tc: UIDetailedTestCase, tcIndex: number): void {
    if (!this.generatedHUData || !this.generatedHUData.detailedTestCases) return;
    tc.isExpanded = !tc.isExpanded;
    this.cdr.detectChanges();
    if (tc.isExpanded) {
      setTimeout(() => this.autoGrowTextareasInCardByIndex(tcIndex), 0);
    }
  }

  handleTestCasesChanged(testCases: EditorUIDetailedTestCase[]): void {
    if (this.generatedHUData) {
      // Guardar la posición actual del scroll antes de actualizar
      const scrollY = window.scrollY;
      const scrollX = window.scrollX;

      this.generatedHUData.detailedTestCases = testCases;

      // Usar markForCheck en lugar de detectChanges para evitar scroll jumps
      this.cdr.markForCheck();

      // Restaurar la posición del scroll
      setTimeout(() => {
        window.scrollTo(scrollX, scrollY);
      }, 0);
    }
  }

  addTestCaseStep(testCase: UIDetailedTestCase): void {
    if (!testCase.steps) testCase.steps = [];
    testCase.steps.push({ numero_paso: testCase.steps.length + 1, accion: '' });
    this.cdr.detectChanges();
    setTimeout(() => {
      const tcIndex = this.generatedHUData?.detailedTestCases.indexOf(testCase);
      if (tcIndex !== undefined && tcIndex !== -1) {
        const cardId = `test-case-card-${this.generatedHUData!.id || 'temp'}-${tcIndex}`;
        const cardElement = this.elRef.nativeElement.querySelector(`#${cardId}`);
        if (cardElement) {
          const textareas = cardElement.querySelectorAll('.test-case-steps-table textarea.table-input');
          if (textareas.length > 0) {
            this.autoGrowTextarea(textareas[textareas.length - 1] as HTMLTextAreaElement);
          }
        }
      }
    }, 0);
  }

  deleteTestCaseStep(testCase: UIDetailedTestCase, stepIndex: number): void {
    if (testCase.steps) {
      testCase.steps.splice(stepIndex, 1);
      testCase.steps.forEach((step: TestCaseStep, idx: number) => (step.numero_paso = idx + 1));
      this.cdr.detectChanges();
    }
  }

  getTestCaseStepDragId(testCase: UIDetailedTestCase, step: TestCaseStep): string {
    const stepIndex = testCase.steps.indexOf(step);
    return `tc-${this.generatedHUData?.id || 'temp'}-step-${stepIndex}`;
  }

  onTestCaseStepDragStart(event: DragEvent, step: TestCaseStep, testCase: UIDetailedTestCase): void {
    this.draggedTestCaseStep = step;
    if (event.dataTransfer) {
      const stepIndex = testCase.steps.indexOf(step);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', stepIndex.toString());
      const targetEl = event.target as HTMLElement;
      const rowEl = targetEl.closest('tr');
      if (rowEl) rowEl.style.opacity = '0.4';
    }
  }

  onTestCaseStepDragOver(event: DragEvent, targetStep: TestCaseStep | undefined, testCase: UIDetailedTestCase): void {
    event.preventDefault();
    if (this.draggedTestCaseStep && event.dataTransfer && targetStep) {
      event.dataTransfer.dropEffect = 'move';
      this.dragOverTestCaseStepId = this.getTestCaseStepDragId(testCase, targetStep);
    } else if (!targetStep && event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
      this.dragOverTestCaseStepId = `tc-${this.generatedHUData?.id || 'temp'}-dropzone-end-tc-${testCase.title.replace(/\s/g, '')}`;
    }
  }

  onTestCaseStepDragLeave(_event: DragEvent): void {
    this.dragOverTestCaseStepId = null;
  }

  onTestCaseStepDrop(event: DragEvent, targetStep: TestCaseStep | undefined, testCase: UIDetailedTestCase): void {
    event.preventDefault();
    this.dragOverTestCaseStepId = null;
    document
      .querySelectorAll('.test-case-steps-table tbody tr[style*="opacity: 0.4"]')
      .forEach((el) => ((el as HTMLElement).style.opacity = '1'));
    if (!this.draggedTestCaseStep || !testCase.steps) {
      this.draggedTestCaseStep = null;
      return;
    }
    const fromIndex = testCase.steps.indexOf(this.draggedTestCaseStep);
    let toIndex = -1;
    if (targetStep) {
      if (this.draggedTestCaseStep === targetStep) {
        this.draggedTestCaseStep = null;
        return;
      }
      toIndex = testCase.steps.indexOf(targetStep);
    } else {
      toIndex = testCase.steps.length;
    }
    if (fromIndex !== -1 && toIndex !== -1 && fromIndex !== toIndex) {
      const itemToMove = testCase.steps.splice(fromIndex, 1)[0];
      if (targetStep || toIndex < testCase.steps.length) {
        testCase.steps.splice(toIndex, 0, itemToMove);
      } else {
        testCase.steps.push(itemToMove);
      }
      testCase.steps.forEach((s: TestCaseStep, i: number) => (s.numero_paso = i + 1));
      this.cdr.detectChanges();
    }
    this.draggedTestCaseStep = null;
  }

  onTestCaseStepDragEnd(_event: DragEvent): void {
    document
      .querySelectorAll('.test-case-steps-table tbody tr[style*="opacity: 0.4"]')
      .forEach((el) => ((el as HTMLElement).style.opacity = '1'));
    this.draggedTestCaseStep = null;
    this.dragOverTestCaseStepId = null;
  }
}
