import { Directive, inject } from '@angular/core';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { Subscription } from 'rxjs';
import { FlowStepsState } from './flow-steps.state';

/** Avance de la generación con IA: mensajes, texto en vivo y cancelación. */
@Directive()
export abstract class AiProgressState extends FlowStepsState {
  protected aiService = inject(AiUnifiedService);
  protected aiStreamSub?: Subscription;

  /** Tokens de razonamiento (CoT) acumulados durante el stream */
  streamingReasoning: string = '';
  /** Tokens de contenido JSON acumulados durante el stream */
  streamingContent: string = '';

  /** Fase de aceptación visual de escenarios */
  acceptedScenarioIndices: number[] = [];
  isAcceptancePhase: boolean = false;

  private aiProgressInterval: ReturnType<typeof setInterval> | null = null;
  private aiProgressIndex = 0;

  get isAiBusy(): boolean {
    return this.loadingScope || this.loadingScenarios || this.isAcceptancePhase;
  }

  get aiProgressTitle(): string {
    if (this.isAcceptancePhase) {
      return 'Escenarios identificados';
    }
    const provider = this.aiService.getActiveProviderName().replace('(por defecto)', '').trim();
    if (this.componentState === 'editingForRefinement') {
      return `Refinando con ${provider}`;
    }
    return `Generando con ${provider}`;
  }

  get aiProgressMessage(): string {
    const id = this.currentHuId ? `${this.currentHuId} · ` : '';
    const title = this.currentHuTitle
      ? this.currentHuTitle.length > 50
        ? this.currentHuTitle.slice(0, 50) + '…'
        : this.currentHuTitle
      : 'Procesando solicitud…';
    return `${id}${title}`;
  }

  get aiProgressStep(): string {
    const shortTech = this.shortTechniqueName(this.currentSelectedTechnique);

    const generationSteps = [
      'Analizando descripción y criterios de aceptación…',
      shortTech ? `Generando escenarios con técnica ${shortTech}…` : 'Generando escenarios de prueba…',
      'Validando resultados…',
    ];

    const refinementSteps = [
      'Leyendo casos de prueba actuales…',
      shortTech ? `Refinando casos con técnica ${shortTech}…` : 'Aplicando ajustes solicitados…',
      'Validando escenarios…',
    ];

    const steps = this.componentState === 'editingForRefinement' ? refinementSteps : generationSteps;
    return steps[this.aiProgressIndex % steps.length];
  }

  protected startAiProgress(): void {
    this.stopAiProgress();
    this.aiProgressIndex = 0;
    this.aiProgressInterval = setInterval(() => {
      this.aiProgressIndex = (this.aiProgressIndex + 1) % 3;
      this.cdr.markForCheck();
    }, 1800);
  }

  protected stopAiProgress(): void {
    if (this.aiProgressInterval) {
      clearInterval(this.aiProgressInterval);
      this.aiProgressInterval = null;
    }
    this.aiProgressIndex = 0;
  }

  /** Cancela la generación/refinamiento en curso desde el modal de progreso. */
  cancelAiGeneration(): void {
    this.aiStreamSub?.unsubscribe();
    this.aiStreamSub = undefined;
    this.stopAiProgress();
    this.loadingScope = false;
    this.loadingScenarios = false;
    this.isAcceptancePhase = false;
    this.acceptedScenarioIndices = [];
    this.streamingReasoning = '';
    this.streamingContent = '';
    this.cdr.detectChanges();
  }

  protected finalizeAfterAcceptance(): void {
    this.loadingScenarios = false;
    this.streamingReasoning = '';
    this.streamingContent = '';
    this.isAcceptancePhase = false;
    this.acceptedScenarioIndices = [];
    this.componentState = 'previewingGenerated';
    this.cdr.detectChanges();

    setTimeout(() => {
      const textareas = document.querySelectorAll('.test-case-steps-table textarea.table-input');
      textareas.forEach((ta) => this.autoGrowTextarea(ta as HTMLTextAreaElement));
    }, 0);
  }

  private shortTechniqueName(technique: string): string {
    const map: Record<string, string> = {
      'Equivalent Partitioning': 'Partición Equiv.',
      'Boundary Value Analysis': 'Val. Límite',
      'Decision Table Testing': 'Tabla Decisión',
      'State Transition Testing': 'Trans. Estado',
    };
    return map[technique] || '';
  }
}
