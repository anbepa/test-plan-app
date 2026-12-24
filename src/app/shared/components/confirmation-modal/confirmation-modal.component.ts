import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  linkedSignal,
  model,
  output,
  signal,
} from '@angular/core';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { latestThoughts, thoughtPhases } from './ai-thoughts';

/** Efecto de escritura: cada cuánto avanza el razonamiento y cuántas letras. */
const TYPING_MS = 25;
const TYPING_LETTERS = 3;

const PHASE_LABELS = {
  idle: '',
  thinking: 'Me encuentro analizando criterios de aceptación y diseñando escenarios…',
  generating: 'Estoy construyendo los casos de prueba…',
};

/** Ventana de confirmación y, en modo `progress`, de avance de la generación con IA. */
@Component({
  selector: 'app-confirmation-modal',
  imports: [BackdropDirective],
  templateUrl: './confirmation-modal.component.html',
  styleUrls: ['./styles/modal.scss', './styles/ai-scene.scss', './styles/ai-insights.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmationModalComponent {
  readonly isOpen = model(false);
  readonly title = input('Confirmación');
  readonly message = input('¿Estás seguro?');
  readonly confirmText = input('Confirmar');
  readonly cancelText = input('Cancelar');
  readonly type = input<'danger' | 'warning' | 'info'>('info');
  readonly mode = input<'confirm' | 'progress'>('confirm');
  readonly progressHint = input('Este proceso puede tardar unos segundos.');
  readonly showProgressBar = input(true);
  readonly allowBackdropClose = input(true);
  readonly allowCancelProgress = input(true);
  readonly cancelProgressText = input('Cancelar generación');
  /** Texto de razonamiento interno (CoT) del modelo recibido vía stream */
  readonly streamingReasoning = input<string>('');
  /** Contenido JSON generándose en tiempo real vía stream */
  readonly streamingContent = input<string>('');
  /** Índices de escenarios ya "aceptados" para la animación de validación */
  readonly acceptedScenarioIndices = input<number[]>([]);
  /** Indica si estamos en fase de aceptación visual de escenarios */
  readonly isAcceptancePhase = input<boolean>(false);
  /** Datos del plan de pruebas para contexto de análisis */
  readonly testPlanData = input<{ huDescription: string } | null>(null);

  readonly confirm = output<void>();
  readonly cancelled = output<void>();
  readonly cancelProgress = output<void>();

  protected readonly isProgressMode = computed(() => this.mode() === 'progress');

  // ── Avance del stream: pensando (CoT), generando (JSON) o inactivo ──

  protected readonly streamingPhase = computed(() => {
    if (this.streamingContent()?.trim()) return 'generating';
    return this.streamingReasoning()?.trim() ? 'thinking' : 'idle';
  });
  protected readonly streamingPhaseLabel = computed(() => PHASE_LABELS[this.streamingPhase()]);

  /** Razonamiento que se ve: va detrás del recibido para que parezca que se escribe. */
  private readonly displayedReasoning = signal('');

  /** Pensar llega hasta el 40 % y escribir los casos hasta el 95 %. */
  protected readonly streamProgress = computed(() => {
    const phase = this.streamingPhase();
    if (phase === 'idle') return 0;
    return phase === 'thinking'
      ? Math.min(40, 5 + this.displayedReasoning().length / 100)
      : Math.min(95, 40 + this.streamingContent().length / 200);
  });
  protected readonly acceptancePercent = computed(() => {
    const total = this.streamingCaseTitles().length;
    return total ? Math.round((this.acceptedScenarioIndices().length / total) * 100) : 100;
  });
  protected readonly progress = computed(() =>
    this.isAcceptancePhase() ? this.acceptancePercent() : this.streamProgress(),
  );
  protected readonly progressPercent = computed(() => Math.round(this.progress()));

  /** Títulos de los casos que ya aparecen en el JSON, aunque esté incompleto. */
  protected readonly streamingCaseTitles = computed(() =>
    Array.from((this.streamingContent() ?? '').matchAll(/"title"\s*:\s*"([^"]+)"/g), ([, title]) => title),
  );

  // ── Pensamiento de la IA ──

  /** Si el texto nuevo no deja ninguna idea, se conservan las anteriores. */
  private readonly thoughts = linkedSignal<string, string[]>({
    source: this.displayedReasoning,
    computation: (reasoning, previous) => {
      const latest = latestThoughts(reasoning, this.testPlanData()?.huDescription);
      return latest.length || !reasoning ? latest : (previous?.value ?? []);
    },
  });
  protected readonly thoughtHierarchy = computed(() =>
    thoughtPhases(this.thoughts(), this.displayedReasoning().length),
  );
  protected readonly isThoughtExpanded = signal(true);
  protected readonly collapsedPhases = signal<string[]>([]);

  constructor() {
    effect((onCleanup) => {
      if (this.streamingPhase() !== 'thinking') {
        this.displayedReasoning.set(this.streamingReasoning() ?? '');
        return;
      }
      const timer = setInterval(() => {
        const shown = this.displayedReasoning().length;
        this.displayedReasoning.set(this.streamingReasoning().slice(0, shown + TYPING_LETTERS));
      }, TYPING_MS);
      onCleanup(() => clearInterval(timer));
    });
  }

  protected toggleThought(): void {
    this.isThoughtExpanded.update((isExpanded) => !isExpanded);
  }

  protected togglePhase(id: string, event: Event): void {
    event.stopPropagation();
    this.collapsedPhases.update((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  }

  // ── Botones ──

  protected onOverlayClick(): void {
    if (!this.allowBackdropClose()) return;
    if (this.isProgressMode()) this.onCancelProgress();
    else this.onCancel();
  }

  protected onCancelProgress(): void {
    if (this.allowCancelProgress()) this.cancelProgress.emit();
  }

  protected onConfirm(): void {
    this.confirm.emit();
    this.isOpen.set(false);
  }

  protected onCancel(): void {
    this.cancelled.emit();
    this.isOpen.set(false);
  }
}
