import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { outputFromObservable } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { ContextSource } from '@domain/models/code-agent.model';
import { HUData } from '@domain/models/hu-data.model';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { TestCaseEditorComponent } from '../test-case-editor/test-case-editor.component';
import { GeneratedPreviewComponent } from './preview/generated-preview.component';
import { BranchPickerStore } from './state/branch-picker.store';
import { CaseGenerationStore } from './state/case-generation.store';
import { CodeExplorerStore } from './state/code-explorer.store';
import { CodeTargetStore } from './state/code-target.store';
import { CriteriaStore } from './state/criteria.store';
import { deliverableHu } from './state/deliverable-hu';
import { ExtraBranchesStore } from './state/extra-branches.store';
import { FlowStepsStore } from './state/flow-steps.store';
import { GeneratorDom } from './state/generator-dom';
import { GeneratorView } from './state/generator.types';
import { HuChangesStore } from './state/hu-changes.store';
import { HuFormStore } from './state/hu-form.store';
import { HuImportStore } from './state/hu-import.store';
import { StepPanelsStore } from './state/step-panels.store';
import { TechContextStore } from './state/tech-context.store';
import { CodeStepComponent } from './steps/code-step.component';
import { ContextStepComponent } from './steps/context-step.component';
import { CriteriaStepComponent } from './steps/criteria-step.component';
import { HuStepComponent } from './steps/hu-step.component';

/** Tiempo que se ve "Enviando al plan de pruebas..." antes de volver al formulario. */
const SUBMITTING_MS = 500;

/** Genera los casos de prueba de una HU y la entrega al plan. */
@Component({
  selector: 'app-test-case-generator',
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
  providers: [
    GeneratorDom,
    HuFormStore,
    StepPanelsStore,
    CriteriaStore,
    TechContextStore,
    BranchPickerStore,
    HuChangesStore,
    ExtraBranchesStore,
    CodeTargetStore,
    CodeExplorerStore,
    HuImportStore,
    CaseGenerationStore,
    FlowStepsStore,
  ],
  templateUrl: './test-case-generator.component.html',
  styleUrls: ['./styles/shared.scss', './test-case-generator.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TestCaseGeneratorComponent implements OnInit {
  protected readonly form = inject(HuFormStore);
  protected readonly criteria = inject(CriteriaStore);
  protected readonly target = inject(CodeTargetStore);
  protected readonly explorer = inject(CodeExplorerStore);
  protected readonly generation = inject(CaseGenerationStore);
  protected readonly flow = inject(FlowStepsStore);
  private readonly importer = inject(HuImportStore);
  private readonly context = inject(TechContextStore);
  private readonly panels = inject(StepPanelsStore);

  readonly initialSprint = input('');
  readonly initialCellName = input('');
  /** HUs guardadas que aún no se añaden al plan. */
  readonly accumulatedHUsCount = input(0);

  /** HU para añadir al plan junto con las guardadas; `null` si solo se añaden las guardadas. */
  readonly huGenerated = output<HUData | null>();
  readonly huSaved = output<HUData>();
  /** `huSaved` indica si, al salir, el usuario pidió guardar la HU generada. */
  readonly generationCancelled = output<{ huSaved: boolean }>();
  readonly cellNameChanged = outputFromObservable(this.form.cellChosen$);

  protected readonly titles: Record<GeneratorView, string> = {
    form: 'Generar casos de prueba',
    preview: 'Previsualización de Casos',
    editing: 'Editando/Refinando Casos',
    submitting: 'Enviando',
  };
  protected readonly sources: { value: ContextSource; label: string; hint: string }[] = [
    {
      value: 'criteria-code',
      label: 'Criterios + código',
      hint: 'Usa los criterios y el código de la HU para casos más precisos.',
    },
    { value: 'criteria', label: 'Solo criterios', hint: 'Usa solo la HU y sus criterios de aceptación.' },
  ];

  /** Lo que se está generando, para la ventana de avance. */
  protected readonly progressMessage = computed(() => {
    const title = this.form.title() || 'Procesando solicitud…';
    const id = this.form.huId() ? `${this.form.huId()} · ` : '';
    return `${id}${title.length > 50 ? `${title.slice(0, 50)}…` : title}`;
  });
  protected readonly progressHu = computed(() => ({ huDescription: this.form.description() }));

  protected readonly isAskingToSave = signal(false);
  private readonly huForm = viewChild<NgForm>('huForm');

  constructor() {
    // Un formulario recién vaciado no muestra los errores del anterior.
    effect(() => {
      const form = this.huForm()?.form;
      if (!this.form.restarts() || !form) return;
      form.markAsPristine();
      form.markAsUntouched();
    });
  }

  ngOnInit(): void {
    this.form.start(this.initialSprint(), this.initialCellName());
    this.target.connect();
  }

  /** Guarda la HU en el navegador y deja el formulario listo para otra. */
  protected save(): void {
    const hu = this.generation.hu();
    if (!hu) return;
    this.huSaved.emit(deliverableHu(hu));
    this.restart();
  }

  /** Añade al plan la HU generada (si la hay) y las guardadas. */
  protected confirm(): void {
    const hu = this.generation.hu();
    if (hu) this.generation.view.set('submitting');
    this.huGenerated.emit(hu && deliverableHu(hu));
    setTimeout(() => this.restart(), SUBMITTING_MS);
  }

  /** Sale de los casos generados; si hay alguno, pregunta antes si se guarda la HU. */
  protected leave(): void {
    if (this.generation.hu()?.detailedTestCases.length) this.isAskingToSave.set(true);
    else this.discard();
  }

  protected saveAndLeave(): void {
    this.isAskingToSave.set(false);
    this.save();
    this.generationCancelled.emit({ huSaved: true });
  }

  protected discard(): void {
    this.isAskingToSave.set(false);
    this.restart();
    this.generationCancelled.emit({ huSaved: false });
  }

  private restart(): void {
    this.generation.reset();
    this.importer.reset();
    this.criteria.reset();
    this.panels.reset();
    this.form.clear();
    this.context.discard();
  }
}
