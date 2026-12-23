import { Directive, inject } from '@angular/core';
import { finalize } from 'rxjs/operators';
import { AzureDevOpsIntegrationService } from '@infrastructure/driven-adapters/integrations/azure-devops-integration.service';
import { AzureDevOpsImportedUserStory } from '@domain/models/azure-devops.model';
import { AiProgressState } from './ai-progress.state';

/** Importación de la HU desde Azure DevOps y reinicio del formulario. */
@Directive()
export abstract class HuImportState extends AiProgressState {
  private azureDevOpsIntegrationService = inject(AzureDevOpsIntegrationService);

  resetToInitialForm(): void {
    this.stopAiProgress();
    this.componentState = 'initialForm';
    this.formError = null;
    const keptSprint = this.currentSprint || this.initialSprint();
    const keptTechnique = this.currentSelectedTechnique || this.AUTO_TECHNIQUE;
    const keptMode = this.currentGenerationMode || this.initialGenerationMode();
    this.currentHuId = '';
    this.currentHuTitle = '';
    this.currentDescription = '';
    this.currentAcceptanceCriteria = '';
    this.criteriaEditing = true;
    this.normalizedCriteria = '';
    this.normalizedCriteriaFor = '';
    this.criteriaCoverageGap = [];
    this.flowNotices = {};
    this.openedSteps.clear();
    this.focusedStep = null;
    this.showOriginalCriteria = false;
    this.generatedHUData = null;
    this.userRefinementContext = '';
    this.refinementTechnique = this.AUTO_TECHNIQUE;
    this.loadingScope = false;
    this.loadingScenarios = false;
    this.errorScope = null;
    this.errorScenarios = null;
    this.azureImportLoading = false;
    this.azureImportSuccessMessage = null;
    this.azureImportErrorMessage = null;
    this.azureNodeNameWarning = null;
    this.cancelCodeExploration();
    this.clearCodeContext();
    this.codeLinkedBranchHint = null;

    // Sin resetForm(): dejaría los campos en null (y borraría la célula) hasta el setTimeout de abajo.
    const huFormDirective = this.huFormDirective();
    huFormDirective?.form.markAsPristine();
    huFormDirective?.form.markAsUntouched();
    this.currentGenerationMode = keptMode;
    this.currentSprint = keptSprint;
    this.currentSelectedTechnique = keptTechnique;
    setTimeout(() => {
      const huFormDirectiveValue = this.huFormDirective();
      if (huFormDirectiveValue?.form) {
        huFormDirectiveValue.form.patchValue({
          cellName: this.cellName,
          currentSprint: this.currentSprint,
          currentHuId: '',
          currentHuTitle: '',
          currentDescription: '',
          currentAcceptanceCriteria: '',
        });
        huFormDirectiveValue.form.updateValueAndValidity();
      }
      this.cdr.detectChanges();
    }, 0);
  }

  importFromAzureDevOps(): void {
    this.azureImportSuccessMessage = null;
    this.azureImportErrorMessage = null;
    this.azureNodeNameWarning = null;

    // Campo híbrido: el ID se toma del campo "ID de la HU"; se mantiene compatibilidad con azureUserStoryIdInput.
    const rawId = (this.currentHuId && this.currentHuId.trim()) || this.azureUserStoryIdInput.trim();
    const trimmedId = rawId.trim();
    const numericId = Number(trimmedId);

    if (!trimmedId || !Number.isInteger(numericId) || numericId <= 0) {
      this.azureImportErrorMessage = 'Ingresa un ID de HU válido (número entero positivo).';
      return;
    }

    this.azureImportLoading = true;

    // Cambios de código de la HU en paralelo con la importación: no se espera a la HU.
    this.resetCodeTargetForNewHu();
    this.currentHuId = String(numericId);
    if (this.usesCodeContext) {
      this.loadHuCodeChanges(numericId);
    }

    this.azureDevOpsIntegrationService
      .importUserStory(numericId)
      .pipe(
        finalize(() => {
          this.azureImportLoading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (importedHu: AzureDevOpsImportedUserStory) => {
          const previousCriteria = this.currentAcceptanceCriteria.trim();
          this.currentHuId = String(importedHu.id);
          this.currentHuTitle = importedHu.title || '';
          this.currentSprint = importedHu.sprint || '';
          this.currentDescription = importedHu.description || '';
          this.currentAcceptanceCriteria = importedHu.acceptanceCriteria || '';
          if (previousCriteria && previousCriteria !== this.currentAcceptanceCriteria.trim()) {
            this.setFlowNotice(
              'criteria',
              `Se reemplazaron los criterios por los de la HU ${importedHu.id} importada desde Azure.`,
            );
          }
          this.criteriaEditing = !this.currentAcceptanceCriteria.trim();
          this.refreshNormalizedCriteria();

          const matchedCell = this.resolveCellFromAzureNodeName(importedHu.nodeName);
          if (matchedCell) {
            this.cellName = matchedCell;
            this.onCellNameChange(this.cellName);
          } else if (importedHu.nodeName?.trim()) {
            this.azureNodeNameWarning = `No se encontró coincidencia para "${importedHu.nodeName}" en el selector de Nombre Célula. Selecciónala manualmente.`;
          }

          this.azureImportSuccessMessage = `HU ${importedHu.id} importada correctamente desde Azure DevOps.`;
          this.azureImportErrorMessage = null;
          this.toastService.success(`HU ${importedHu.id} importada correctamente desde Azure DevOps.`);
          // Importada la HU, su paso se resume para dejar a la vista lo que falta.
          this.openedSteps.delete('hu');
          this.focusedStep = null;
          this.showOriginalCriteria = false;
          setTimeout(() => this.autoGrowFormTextareas(), 0);
        },
        error: (error: unknown) => {
          this.azureImportErrorMessage = this.getAzureImportErrorMessage(error);
          this.azureImportSuccessMessage = null;
          this.toastService.error(this.azureImportErrorMessage);
        },
      });
  }

  private resolveCellFromAzureNodeName(nodeName: string): string | null {
    const normalizedNode = nodeName.trim().toLowerCase();
    if (!normalizedNode) {
      return null;
    }

    const exactMatch = this.cellOptions.find((option) => option.trim().toLowerCase() === normalizedNode);
    if (exactMatch) {
      return exactMatch;
    }

    const suffixMatch = this.cellOptions.find((option) => {
      const normalizedOption = option.trim().toLowerCase();
      return normalizedNode.endsWith(`- ${normalizedOption}`) || normalizedNode.endsWith(normalizedOption);
    });

    return suffixMatch ?? null;
  }

  private getAzureImportErrorMessage(error: unknown): string {
    if (typeof error === 'string') {
      return error;
    }

    if (error && typeof error === 'object') {
      const anyError = error as Record<string, any>;
      const backendMessage = anyError['error']?.['message'] || anyError['message'] || anyError['userMessage'];
      if (typeof backendMessage === 'string' && backendMessage.trim()) {
        return backendMessage;
      }
    }

    return 'No fue posible importar la HU desde Azure DevOps. Verifica la conexión e intenta nuevamente.';
  }
}
