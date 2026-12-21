import { Directive } from '@angular/core';
import { DetailedTestCase as OriginalDetailedTestCase, HUData as OriginalHUData } from '@shared/models/hu-data.model';
import { saveAs } from 'file-saver';
import { CaseEditingState } from './case-editing.state';

/** Entrega de la HU generada: guardar temporalmente, confirmar en el plan y exportar. */
@Directive()
export abstract class HuDeliveryState extends CaseEditingState {
  /**
   * Guarda la HU actual individualmente (sin salir del formulario)
   * Este método permite acumular múltiples HUs antes de confirmar el plan completo
   */
  saveCurrentHU() {
    if (
      this.generatedHUData &&
      this.generatedHUData.detailedTestCases &&
      this.generatedHUData.detailedTestCases.length > 0 &&
      !this.generatedHUData.detailedTestCases[0].title.startsWith('Error')
    ) {
      // Preparar datos usando el mismo método que confirmAndEmitHUDataToPlan
      const dataToEmit: OriginalHUData = this.prepareHUDataForEmit();

      // Emitir al padre para que acumule en memoria
      this.huSaved.emit(dataToEmit);

      // Nota: El toast de confirmación se muestra en el componente padre (test-plan-generator)
      // para evitar duplicados

      // Resetear formulario para permitir agregar otra HU
      setTimeout(() => {
        this.resetToInitialForm();
        this.componentState = 'initialForm';
      }, 100);
    } else {
      this.toastService.warning('No hay datos válidos para guardar. Por favor genera casos de prueba primero');
    }
  }

  /**
   * Confirma y envía señal al padre para crear el plan de pruebas
   * Siempre guarda la HU actual (si existe) antes de crear el plan
   */
  confirmAndEmitHUDataToPlan() {
    // Calcular el número total de HUs que se guardarán
    const totalHUs = this.generatedHUData ? this.accumulatedHUsCount() + 1 : this.accumulatedHUsCount();

    if (totalHUs === 0) {
      this.toastService.warning('No hay HUs para guardar');
      return;
    }

    if (this.generatedHUData) {
      this.componentState = 'submitting';

      // Preparar datos de la HU actual
      const dataToEmit: OriginalHUData = this.prepareHUDataForEmit();

      // Emitir al padre - esto guardará la HU y creará el plan con toasts
      this.huGenerated.emit(dataToEmit);

      // Resetear el formulario después de emitir
      setTimeout(() => {
        this.resetToInitialForm();
      }, 500);
    } else {
      // Si no hay HU actual, mostrar mensaje
      console.warn('[WARNING] No hay HU generada para añadir al plan');

      // Si hay HUs guardadas previamente, el plan se puede crear igual
      if (this.accumulatedHUsCount() > 0) {
        // Emitir evento vacío para indicar que se debe crear el plan con las HUs existentes
        this.huGenerated.emit({} as any);

        // Resetear el formulario
        setTimeout(() => {
          this.resetToInitialForm();
        }, 500);
      } else {
        this.toastService.warning('No hay HUs guardadas para crear un plan');
      }
    }
  }

  /**
   * Prepara los datos de la HU para emitir al padre
   * Centraliza la lógica de limpieza y formato
   */
  private prepareHUDataForEmit(): OriginalHUData {
    const dataToEmit: OriginalHUData = {
      ...this.generatedHUData!,
      detailedTestCases: (this.generatedHUData!.detailedTestCases || []).map((uiTc) => {
        uiTc.title = (uiTc.title || '').trim() || 'Caso de prueba sin título';
        uiTc.preconditions = (uiTc.preconditions || '').trim() || 'N/A';
        uiTc.expectedResults = (uiTc.expectedResults || '').trim() || 'N/A';
        if (uiTc.steps) {
          uiTc.steps.forEach((step) => {
            step.accion = (step.accion || '').trim() || 'Acción no definida.';
          });
        } else {
          uiTc.steps = [{ numero_paso: 1, accion: 'Pasos no definidos.' }];
        }
        if (uiTc.steps.length === 0) {
          uiTc.steps.push({ numero_paso: 1, accion: 'Pasos no definidos.' });
        }
        const { isExpanded, ...originalTc } = uiTc;
        return originalTc as OriginalDetailedTestCase;
      }),
    };

    dataToEmit.generatedTestCaseTitles = this.formatSimpleScenarioTitles(
      (dataToEmit.detailedTestCases || []).map((tc) => tc.title),
    );

    dataToEmit.originalInput.selectedTechnique = dataToEmit.originalInput.selectedTechnique || this.AUTO_TECHNIQUE;

    if (this.refinementTechnique && dataToEmit.originalInput.selectedTechnique !== this.refinementTechnique) {
      dataToEmit.originalInput.selectedTechnique = this.refinementTechnique;
    }

    return dataToEmit;
  }

  exportExecutionMatrixLocal(): void {
    if (
      !this.generatedHUData ||
      !this.generatedHUData.detailedTestCases ||
      this.generatedHUData.detailedTestCases.length === 0 ||
      this.generatedHUData.detailedTestCases.some(
        (tc) =>
          tc.title.startsWith('Error') ||
          tc.title === 'Información Insuficiente' ||
          tc.title === 'Imágenes no interpretables o técnica no aplicable' ||
          tc.title === 'Refinamiento no posible con el contexto actual',
      )
    ) {
      this.toastService.warning('No hay casos de prueba válidos para exportar o los casos generados indican un error');
      return;
    }
    const hu = this.generatedHUData;
    const csvHeader = ['ID Caso', 'Escenario de Prueba', 'Precondiciones', 'Paso a Paso', 'Resultado Esperado'];
    const csvRows = hu.detailedTestCases.map((tc, index) => {
      const stepsString = Array.isArray(tc.steps)
        ? tc.steps.map((step) => `${step.numero_paso}. ${step.accion}`).join('\n')
        : 'Pasos no disponibles.';
      return [
        `"${(hu.id + '_CP' + (index + 1)).replace(/"/g, '""')}"`,
        `"${(tc.title || '').replace(/"/g, '""')}"`,
        `"${(tc.preconditions || '').replace(/"/g, '""')}"`,
        `"${stepsString.replace(/"/g, '""')}"`,
        `"${(tc.expectedResults || '').replace(/"/g, '""')}"`,
      ];
    });
    const csvFullContent = [csvHeader.join(','), ...csvRows.map((row) => row.join(','))].join('\r\n');
    saveAs(
      new Blob(['\uFEFF' + csvFullContent], { type: 'text/csv;charset=utf-8;' }),
      `MatrizEjecucion_${hu.id}_${new Date().toISOString().split('T')[0]}.csv`,
    );
  }
}
