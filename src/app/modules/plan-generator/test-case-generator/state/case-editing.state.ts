import { Directive } from '@angular/core';
import { UIDetailedTestCase as EditorUIDetailedTestCase } from '../../test-case-editor/test-case-editor.component';
import { CaseGenerationState } from './case-generation.state';

/** Edición de los casos generados: desplegar, agregar, eliminar y reordenar pasos. */
@Directive()
export abstract class CaseEditingState extends CaseGenerationState {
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
}
