import { ScenarioGenerationInput, ScenarioGenerationService } from '@core/ai/scenario-generation.service';
import { formatScenarioTitles } from '@core/ai/scenario-steps';
import { Directive, inject } from '@angular/core';
import { DetailedTestCase as OriginalDetailedTestCase, GenerationMode } from '@shared/models/hu-data.model';
import { aiUserMessage } from '@shared/utils/error-message';
import { UIHUData } from './generator.types';
import { HuImportState } from './hu-import.state';

/** Generación y refinamiento de los casos de prueba con IA. */
@Directive()
export abstract class CaseGenerationState extends HuImportState {
  private scenarioGeneration = inject(ScenarioGenerationService);

  private parseFileNameForSorting(fileName: string): { main: number; sub: number } {
    const nameWithoutExtension = fileName.substring(0, fileName.lastIndexOf('.')) || fileName;
    const parts = nameWithoutExtension
      .split(/[^0-9]+/g)
      .filter(Boolean)
      .map((p) => parseInt(p, 10));
    return {
      main: parts.length > 0 && !isNaN(parts[0]) ? parts[0] : Infinity,
      sub: parts.length > 1 && !isNaN(parts[1]) ? parts[1] : parts.length > 0 && !isNaN(parts[0]) ? 0 : Infinity,
    };
  }

  generateIdFromTitle(title: string, mode: GenerationMode): string {
    if (!title || !mode) return '';
    const prefix = 'HU_';
    const sanitizedTitle = title
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^\w-]+/g, '');
    return `${prefix}${sanitizedTitle.substring(0, 20)}_${Date.now().toString().slice(-4)}`;
  }

  generateInitialHuAndCases(): void {
    this.formError = null;
    this.errorScope = null;
    this.errorScenarios = null;
    if (this.isFormInvalidForGeneration()) {
      this.formError = 'Por favor, completa todos los campos requeridos.';
      this.huFormDirective?.form.markAllAsTouched();
      return;
    }
    // Con código como fuente: si aún no hay contexto técnico, el agente explora
    // primero y al terminar continúa automáticamente con la generación.
    if (this.needsCriteriaNormalization) {
      this.refreshNormalizedCriteria().then(() => this.generateInitialHuAndCases());
      return;
    }
    if (this.usesCodeContext && !this.codeContextText.trim()) {
      this.exploreCode(() => this.generateInitialHuAndCases());
      return;
    }
    this.criteriaCoverageGap = [];
    const codeContext = this.usesCodeContext ? this.codeContextText.trim() : '';
    const huData: UIHUData = {
      originalInput: {
        generationMode: this.currentGenerationMode,
        description: this.currentDescription,
        acceptanceCriteria: this.effectiveCriteria,
        selectedTechnique: this.currentSelectedTechnique || this.AUTO_TECHNIQUE,
        userRequest: '',
        codeContext: codeContext || undefined,
        contextSource: codeContext ? this.contextSource : undefined,
      },
      id: this.currentHuId.trim(),
      title: this.currentHuTitle.trim(),
      sprint: this.currentSprint.trim(),
      generatedScope: '',
      detailedTestCases: [],
      generatedTestCaseTitles: '',
      refinementTechnique: this.currentSelectedTechnique || this.AUTO_TECHNIQUE,
      refinementContext: '',
      editingScope: false,
      loadingScope: false,
      errorScope: null,
      isScopeDetailsOpen: this.currentGenerationMode === 'text',
    };
    this.generatedHUData = huData;
    this.refinementTechnique = this.currentSelectedTechnique || this.AUTO_TECHNIQUE;
    this.cdr.detectChanges();

    const generationInput: ScenarioGenerationInput = {
      description: huData.originalInput.description!,
      acceptanceCriteria: huData.originalInput.acceptanceCriteria!,
      technique: this.currentSelectedTechnique || this.AUTO_TECHNIQUE,
      codeContext,
      contextSource: this.contextSource,
      doubts: this.criteriaDoubts,
    };

    // GENERACIÓN EN MODO STREAM (deepseek-flash)
    if (huData.originalInput.generationMode === 'text') {
      this.loadingScenarios = true;
      this.errorScenarios = null;
      this.streamingReasoning = '';
      this.streamingContent = '';
      this.startAiProgress();

      let coverageRepair: Promise<void> | null = null;
      this.aiStreamSub = this.aiService
        .generateTestCasesSmartStream(
          huData.originalInput.description!,
          huData.originalInput.acceptanceCriteria!,
          this.currentSelectedTechnique || this.AUTO_TECHNIQUE,
          '',
          codeContext,
          this.contextSource,
        )
        .subscribe({
          next: (event: any) => {
            this.streamingReasoning = event.reasoning || '';
            this.streamingContent = event.content || '';
            this.cdr.detectChanges();

            if (event.done) {
              // Parsear el JSON completo una vez terminado el stream
              const generated = this.scenarioGeneration.buildGenerated(event.content, generationInput);
              if (generated && this.generatedHUData) {
                this.generatedHUData.generatedScope = generated.scope;
                this.generatedHUData.detailedTestCases = generated.cases.map((tc, index) => ({
                  ...tc,
                  isExpanded: index === 0,
                }));
                this.generatedHUData.generatedTestCaseTitles = generated.titles;
                this.criteriaCoverageGap = generated.coverageGap;
                if (this.criteriaCoverageGap.length && this.contextSource !== 'criteria') {
                  coverageRepair = this.repairCoverage(generationInput);
                }
              } else {
                console.error(
                  '[GENERATION] Stream finalizado sin casos parseables. Longitud content:',
                  (event.content || '').length,
                );
                this.errorScenarios =
                  'La respuesta de la IA llegó incompleta o con formato inválido. Vuelve a intentar la generación.';
              }
            }
          },
          error: (e: any) => {
            console.error('[GENERATION] Error en streaming:', e);
            this.loadingScenarios = false;
            this.streamingReasoning = '';
            this.streamingContent = '';
            // La pantalla sigue en el formulario: el aviso va junto al botón de generar.
            this.formError = `No se pudieron generar los casos. ${aiUserMessage(e) || 'Intenta de nuevo.'}`;
            this.stopAiProgress();
            this.cdr.detectChanges();
          },
          complete: async () => {
            if (coverageRepair) await coverageRepair;
            this.stopAiProgress();
            this.isAcceptancePhase = true;
            this.acceptedScenarioIndices = [];
            this.cdr.detectChanges();

            // Animar la aceptación secuencial de cada escenario
            const totalCases = this.generatedHUData?.detailedTestCases?.length || 0;
            if (totalCases > 0) {
              const delay = Math.min(400, 2000 / totalCases); // max 2s total
              let idx = 0;
              const acceptInterval = setInterval(() => {
                this.acceptedScenarioIndices = [...this.acceptedScenarioIndices, idx];
                this.cdr.detectChanges();
                idx++;
                if (idx >= totalCases) {
                  clearInterval(acceptInterval);
                  // Breve pausa final antes de transicionar
                  setTimeout(() => this.finalizeAfterAcceptance(), 500);
                }
              }, delay);
            } else {
              this.finalizeAfterAcceptance();
            }
          },
        });
    }
  }

  /**
   * Si la IA dejó criterios (o cambios de la HU) sin escenario, pide en una llamada aparte solo los
   * casos que faltan y los agrega. No aplica en "Solo criterios".
   */
  private async repairCoverage(input: ScenarioGenerationInput): Promise<void> {
    const gap = [...this.criteriaCoverageGap];
    const current = this.generatedHUData?.detailedTestCases || [];
    if (!gap.length || !this.generatedHUData) return;
    try {
      const repaired = await this.scenarioGeneration.repairCoverage(input, current, gap);
      if (!repaired || !this.generatedHUData) return;
      const added = repaired.cases.slice(current.length).map((tc) => ({ ...tc, isExpanded: false }));
      this.generatedHUData.detailedTestCases = [...current, ...added];
      this.criteriaCoverageGap = repaired.coverageGap;
    } catch (error) {
      console.warn('[GENERATION] No se pudo completar la cobertura automáticamente:', error);
    }
  }

  startRefinementMode(): void {
    if (this.generatedHUData && this.generatedHUData.detailedTestCases) {
      this.componentState = 'editingForRefinement';
      this.refinementTechnique = this.generatedHUData.originalInput.selectedTechnique || this.AUTO_TECHNIQUE;
      this.generatedHUData.detailedTestCases.forEach((tc, index) => {
        tc.isExpanded = index === 0;
      });
      this.cdr.detectChanges();
      setTimeout(() => {
        if (
          this.generatedHUData &&
          this.generatedHUData.detailedTestCases.length > 0 &&
          this.generatedHUData.detailedTestCases[0].isExpanded
        ) {
          this.autoGrowTextareasInCardByIndex(0);
        }
      }, 0);
    }
  }

  refineHuCasesWithAI(): void {
    if (!this.generatedHUData) {
      this.formError = 'No hay datos generados para refinar.';
      return;
    }
    this.refinementTechnique = this.refinementTechnique || this.AUTO_TECHNIQUE;
    this.generatedHUData.detailedTestCases.forEach((tc) => {
      if (tc.steps) {
        tc.steps.forEach((step) => {
          if (!step.accion || step.accion.trim() === '') {
            step.accion = 'Acción no definida por el usuario.';
          }
        });
      }
    });
    // Refinamiento en modo STREAM
    this.formError = null;
    this.loadingScenarios = true;
    this.cdr.detectChanges();
    this.errorScenarios = null;
    this.streamingReasoning = '';
    this.streamingContent = '';
    this.startAiProgress();

    // Preparar casos para envío (quitar propiedades UI)
    const casesToRefine = this.generatedHUData.detailedTestCases.map((uiTc) => {
      const { isExpanded, ...originalTc } = uiTc;
      return originalTc as OriginalDetailedTestCase;
    });
    this.aiService
      .refineTestCasesDirectStream(
        this.generatedHUData.originalInput,
        casesToRefine,
        this.refinementTechnique || this.AUTO_TECHNIQUE,
        this.userRefinementContext,
      )
      .subscribe({
        next: (event: any) => {
          this.streamingReasoning = event.reasoning || '';
          this.streamingContent = event.content || '';
          this.cdr.detectChanges();

          if (event.done) {
            const refined = this.scenarioGeneration.buildRefined(event.content);
            if (refined && this.generatedHUData) {
              const existingExpansionStates = new Map<string, boolean>();
              this.generatedHUData.detailedTestCases.forEach((existingTc) => {
                existingExpansionStates.set(existingTc.title, existingTc.isExpanded || false);
              });
              this.generatedHUData.detailedTestCases = refined.map((tc, index) => ({
                ...tc,
                isExpanded: existingExpansionStates.get(tc.title) || index === 0,
              }));
              this.generatedHUData.generatedTestCaseTitles = this.formatSimpleScenarioTitles(
                refined.map((tc) => tc.title),
              );
            }
          }
        },
        error: (e: any) => {
          console.error('[REFINEMENT] Error en streaming:', e);
          this.loadingScenarios = false;
          this.streamingReasoning = '';
          this.streamingContent = '';
          this.stopAiProgress();
          this.formError = `No se pudieron refinar los casos. ${aiUserMessage(e) || 'Intenta de nuevo.'}`;
          this.cdr.detectChanges();
        },
        complete: () => {
          this.loadingScenarios = false;
          this.streamingReasoning = '';
          this.streamingContent = '';
          this.stopAiProgress();
          this.componentState = 'editingForRefinement';
          this.cdr.detectChanges();
          setTimeout(() => {
            if (this.generatedHUData && this.generatedHUData.detailedTestCases) {
              this.generatedHUData.detailedTestCases.forEach((tc, index) => {
                if (tc.isExpanded) {
                  this.autoGrowTextareasInCardByIndex(index);
                }
              });
            }
          }, 0);
        },
      });
  }

  cancelRefinementEditing(): void {
    this.componentState = 'previewingGenerated';
    this.cdr.detectChanges();
  }

  // Handlers para el nuevo componente TestCaseEditor
  handleRefineWithAI(event: { technique: string; context: string }): void {
    this.refinementTechnique = event.technique || this.AUTO_TECHNIQUE;
    this.userRefinementContext = event.context;
    this.refineHuCasesWithAI();
  }

  formatSimpleScenarioTitles(titles: string[]): string {
    return formatScenarioTitles(titles);
  }
}
