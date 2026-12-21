import { Component, OnInit, OnDestroy, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { TestCaseEditorComponent } from '../test-case-editor/test-case-editor.component';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { CellsConfigService } from '@core/services/cells-config.service';

import { HuStepComponent } from './steps/hu-step.component';
import { CriteriaStepComponent } from './steps/criteria-step.component';
import { CodeStepComponent } from './steps/code-step.component';
import { ContextStepComponent } from './steps/context-step.component';
import { GeneratedPreviewComponent } from './preview/generated-preview.component';
import { HuDeliveryState } from './state/hu-delivery.state';

@Component({
  selector: 'app-test-case-generator',
  standalone: true,
  imports: [
    FormsModule,
    TestCaseEditorComponent,
    ConfirmationModalComponent,
    HuStepComponent,
    CriteriaStepComponent,
    CodeStepComponent,
    ContextStepComponent,
    GeneratedPreviewComponent,
  ],
  templateUrl: './test-case-generator.component.html',
  styleUrls: ['./styles/shared.css', './test-case-generator.component.css'],
})
export class TestCaseGeneratorComponent extends HuDeliveryState implements OnInit, OnDestroy {
  private cellsConfigService = inject(CellsConfigService);
  private cellsSub?: Subscription;

  isCancelModalOpen: boolean = false;
  cancelModalTitle: string = 'Cancelar generación';
  cancelModalMessage: string =
    '¿Deseas guardar esta HU antes de cancelar? Si no guardas, se perderán los casos de prueba generados.';

  private readonly macTemplateId = '1FVRJav4D93FeWVq8GqcmYqaVSFBegamT';
  private readonly windowsTemplateId = '1sJ_zIcabBfKmxEgaOWX6_5oq5xol6CkU';

  ngOnInit(): void {
    this.bindPointerTracking();
    this.loadCodeProvider();
    this.currentGenerationMode = this.initialGenerationMode();
    this.currentSprint = this.initialSprint();
    this.cellName = this.initialCellName();
    this.resetToInitialForm();

    // Lista de "Nombre Célula" configurable por usuario (Configuración -> BD).
    this.cellsSub = this.cellsConfigService.cells$.subscribe((cells) => {
      this.cellOptions = cells && cells.length ? cells : CellsConfigService.DEFAULT_CELLS.slice();
      // Si la selección actual ya no existe en la lista, se limpia.
      if (this.cellName && !this.cellOptions.includes(this.cellName)) {
        this.cellName = '';
      }
      this.cdr.markForCheck();
    });
  }

  ngOnDestroy(): void {
    if (this.autoExploreTimer) clearTimeout(this.autoExploreTimer);
    this.unbindPointerTracking();
    this.stopAiProgress();
    this.aiStreamSub?.unsubscribe();
    this.cellsSub?.unsubscribe();
    this.codeAgentSub?.unsubscribe();
  }

  handleCancelGeneration() {
    // Si hay datos generados, preguntar si quiere guardarlos
    if (
      this.generatedHUData &&
      this.generatedHUData.detailedTestCases &&
      this.generatedHUData.detailedTestCases.length > 0 &&
      !this.generatedHUData.detailedTestCases[0].title.startsWith('Error')
    ) {
      this.cancelModalMessage = `¿Deseas guardar la HU "${this.generatedHUData.title}" antes de cancelar? Si no guardas, se perderán los casos de prueba generados.`;
      this.isCancelModalOpen = true;
    } else {
      // No hay datos que guardar, cancelar directamente
      this.resetToInitialForm();
      // TODO: The 'emit' function requires a mandatory void argument
      this.generationCancelled.emit();
    }
  }

  confirmSaveOnCancel(): void {
    this.saveCurrentHU();
    // TODO: The 'emit' function requires a mandatory void argument
    this.generationCancelled.emit();
    this.isCancelModalOpen = false;
  }

  discardOnCancel(): void {
    this.resetToInitialForm();
    // TODO: The 'emit' function requires a mandatory void argument
    this.generationCancelled.emit();
    this.isCancelModalOpen = false;
  }

  downloadTemplate(os: 'mac' | 'windows'): void {
    let fileId = '';
    if (os === 'mac') {
      fileId = this.macTemplateId;
    } else if (os === 'windows') {
      fileId = this.windowsTemplateId;
    }
    if (!fileId) return;
    const url = `https://drive.google.com/uc?export=download&id=${fileId}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
}
