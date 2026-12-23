import {
  Directive,
  NgZone,
  ElementRef,
  PLATFORM_ID,
  ChangeDetectorRef,
  inject,
  output,
  input,
  viewChild
} from '@angular/core';
import { NgForm } from '@angular/forms';
import { HUData as OriginalHUData, GenerationMode } from '@domain/models/hu-data.model';
import { ToastService } from '@core/services/toast.service';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import { ContextSource } from '@domain/models/code-agent.model';
import { UIHUData, ComponentState, FlowStepId } from './generator.types';

/** Datos de la HU y del formulario que comparten todos los pasos del generador. */
@Directive()
export abstract class HuFormState {
  protected platformId = inject<object>(PLATFORM_ID);
  protected cdr = inject(ChangeDetectorRef);
  protected elRef = inject(ElementRef);
  protected toastService = inject(ToastService);
  protected ngZone = inject(NgZone);

  protected readonly AUTO_TECHNIQUE = 'Automática';

  readonly initialGenerationMode = input<GenerationMode>('text');
  readonly initialSprint = input<string>('');
  readonly initialCellName = input<string>('');
  readonly accumulatedHUsCount = input<number>(0);
  readonly huGenerated = output<OriginalHUData>();
  readonly huSaved = output<OriginalHUData>();
  /** `huSaved` indica si, al salir, el usuario pidió guardar la HU generada. */
  readonly generationCancelled = output<{ huSaved: boolean }>();
  readonly cellNameChanged = output<string>();

  componentState: ComponentState = 'initialForm';
  currentGenerationMode: GenerationMode = 'text';

  currentHuId: string = '';
  currentHuTitle: string = '';
  currentSprint: string = '';
  currentDescription: string = '';
  currentAcceptanceCriteria: string = '';

  // ---- Fuente de contexto: criterios y/o código fuente (Azure Repos) ----
  readonly contextSourceOptions: { value: ContextSource; label: string; hint: string }[] = [
    {
      value: 'criteria-code',
      label: 'Criterios + código',
      hint: 'Usa los criterios y el código de la HU para casos más precisos.',
    },
    { value: 'criteria', label: 'Solo criterios', hint: 'Usa solo la HU y sus criterios de aceptación.' },
  ];
  /** El usuario eligió el modo a mano: no se cambia solo. */
  protected contextSourceTouched = false;
  contextSource: ContextSource = 'criteria';
  /** Vista markdown (false) o edición en texto (true). */
  criteriaEditing: boolean = true;
  /** CA-xx que quedaron sin escenario en la última generación. */
  criteriaCoverageGap: string[] = [];
  /** Por qué un paso se limpió o rehízo solo (p. ej. al importar otra HU): se muestra en el paso. */
  flowNotices: Partial<Record<FlowStepId, string>> = {};
  /** Pasos completados que el usuario abrió a mano: no se vuelven a resumir solos. */
  protected openedSteps = new Set<FlowStepId>();
  /** Paso donde está el foco: no se resume mientras se escribe en él. */
  protected focusedStep: FlowStepId | null = null;
  /** Texto original de los criterios visible aunque ya exista la lista CA-xx. */
  showOriginalCriteria: boolean = false;

  /** Errores que se arreglan actualizando el PAT de Azure DevOps en Configuración. */
  isPatError(message: string | null | undefined): boolean {
    return !!message && /\bPAT\b/.test(message);
  }

  /**
   * Mientras el usuario elige proyecto, repositorio y rama, el paso no debe
   * cerrarse solo: al elegir el repositorio se autoselecciona la rama principal,
   * el paso quedaba "completo" y se contraía (en móvil los selectores nativos no
   * retienen el foco), sin dejar elegir la rama de la HU. Queda abierto hasta
   * que el usuario pulse Contraer.
   */
  keepStepOpen(id: FlowStepId): void {
    this.openedSteps.add(id);
  }

  /** trackBy por etiqueta: evita que listas calculadas en getters se reconstruyan en cada revisión. */
  trackByLabel(_: number, item: { label?: string }): string | undefined {
    return item?.label;
  }

  flowNotice(id: FlowStepId): string | undefined {
    return this.flowNotices[id];
  }

  dismissFlowNotice(id: FlowStepId): void {
    delete this.flowNotices[id];
  }

  protected setFlowNotice(id: FlowStepId, message: string): void {
    this.flowNotices = { ...this.flowNotices, [id]: message };
  }

  get usesCodeContext(): boolean {
    return this.contextSource !== 'criteria';
  }

  /** Pasa a edición y ajusta la altura del textarea cuando ya es visible. */
  editCriteria(): void {
    this.criteriaEditing = true;
    this.growAndFocus('tcCurrentAcceptanceCriteria');
  }

  protected growAndFocus(id: string): void {
    setTimeout(() => {
      const textarea = this.elRef.nativeElement.querySelector(`#${id}`) as HTMLTextAreaElement | null;
      if (!textarea) return;
      this.autoGrowTextarea(textarea);
      textarea.focus();
    }, 0);
  }
  currentSelectedTechnique: string = this.AUTO_TECHNIQUE;
  refinementTechnique: string = this.AUTO_TECHNIQUE;
  userRefinementContext: string = '';
  azureUserStoryIdInput: string = '';
  azureImportLoading: boolean = false;
  azureImportSuccessMessage: string | null = null;
  azureImportErrorMessage: string | null = null;
  azureNodeNameWarning: string | null = null;

  get currentHuDataForModal() {
    return {
      huId: this.currentHuId,
      huTitle: this.currentHuTitle,
      huDescription: this.currentDescription,
      acceptanceCriteria: this.currentAcceptanceCriteria,
    };
  }

  cellName: string = '';
  cellOptions: string[] = CellsConfigService.DEFAULT_CELLS.slice();

  generatedHUData: UIHUData | null = null;

  formError: string | null = null;
  loadingScope: boolean = false;
  loadingScenarios: boolean = false;
  errorScope: string | null = null;
  errorScenarios: string | null = null;

  readonly huFormDirective = viewChild<NgForm>('huForm');

  /** Muestra el error de un campo del formulario (el control puede no existir aún en el primer render). */
  showFieldError(form: NgForm, name: string): boolean {
    const ctrl = form.controls[name] as NgForm['controls'][string] | undefined;
    // Al enviar con datos incompletos todos los campos quedan `touched`.
    return !!ctrl?.invalid && (!!ctrl.dirty || !!ctrl.touched);
  }

  onCellNameChange(cellName: string): void {
    this.cellNameChanged.emit(cellName);
  }

  /** Ajusta la altura de los textareas del formulario inicial (descripcion, criterios, contexto). */
  public autoGrowFormTextareas(): void {
    const ids = ['tcCurrentDescription', 'tcCurrentAcceptanceCriteria', 'tcCodeContext'];
    ids.forEach((id) => {
      const ta = this.elRef.nativeElement.querySelector(`#${id}`) as HTMLTextAreaElement | null;
      if (ta) this.autoGrowTextarea(ta);
    });
  }

  public autoGrowTextarea(element: unknown): void {
    if (element && element instanceof HTMLTextAreaElement) {
      // Altura maxima permitida (debe coincidir con max-height de .auto-grow en el CSS)
      const MAX_HEIGHT = 480;
      element.style.height = 'auto';
      // eslint-disable-next-line no-self-assign -- se conserva el comportamiento previo del auto-crecimiento
      element.scrollTop = element.scrollTop;
      const contentHeight = element.scrollHeight;
      if (contentHeight > MAX_HEIGHT) {
        // El contenido excede el maximo: fijar altura y habilitar scroll interno
        element.style.height = MAX_HEIGHT + 'px';
        element.style.overflowY = 'auto';
      } else {
        // El contenido cabe: crecer con el contenido y ocultar el scroll
        element.style.height = contentHeight + 'px';
        element.style.overflowY = 'hidden';
      }
    }
  }

  protected autoGrowTextareasInCardByIndex(tcIndex: number): void {
    if (
      !this.generatedHUData ||
      !this.generatedHUData.detailedTestCases ||
      !this.generatedHUData.detailedTestCases[tcIndex] ||
      !this.generatedHUData.detailedTestCases[tcIndex].isExpanded
    ) {
      return;
    }
    const cardId = `test-case-card-${this.generatedHUData.id || 'temp'}-${tcIndex}`;
    const cardElement = this.elRef.nativeElement.querySelector(`#${cardId}`);
    if (cardElement) {
      const textareas = cardElement.querySelectorAll(
        '.form-group textarea.form-control, .test-case-steps-table textarea.table-input',
      );
      textareas.forEach((ta: HTMLTextAreaElement) => {
        if (ta.offsetParent !== null) {
          this.autoGrowTextarea(ta);
        }
      });
    }
  }
}
