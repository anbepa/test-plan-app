import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  input,
  linkedSignal,
  viewChildren,
} from '@angular/core';
import { MarkdownLitePipe, sourceCell } from '../../pipes/markdown-lite.pipe';
import { parseTechContext } from '../../utils/tech-context-parser';

/**
 * Vista visual del contexto técnico del agente: resumen, flujo de ejecución
 * como diagrama y el resto en secciones plegables. Solo presentación; el texto
 * se edita con "Editar" y es el que se envía a la IA.
 */
@Component({
  selector: 'app-tech-context-view',
  imports: [MarkdownLitePipe],
  templateUrl: './tech-context-view.component.html',
  styleUrls: ['./tech-context-view.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:resize)': 'measure()' },
})
export class TechContextViewComponent {
  readonly context = input('');

  protected readonly model = computed(() => parseTechContext(this.context()));
  protected readonly ruleCount = computed(() => this.rules().length);
  protected readonly changedRules = computed(() => this.rules().filter((rule) => rule.change === 'CAMBIO HU').length);
  protected readonly unverifiedRecipe = computed(
    () => this.model().recipe.filter((item) => item.unverified > 0).length,
  );
  protected readonly unconfirmed = computed(() => this.model().equivalences.filter((item) => !item.confirmed).length);
  private readonly rules = computed(() => this.model().ruleGroups.flatMap((group) => group.rules));

  private readonly clampEls = viewChildren<ElementRef<HTMLElement>>('clampEl');
  /** Bloques recortados que el usuario abrió ("Ver más"); un contexto nuevo empieza con todos recortados. */
  private readonly opened = linkedSignal<string, string[]>({ source: this.context, computation: () => [] });
  /** Bloques cuyo texto no cabe en las líneas visibles: solo esos muestran "Ver más". */
  protected readonly overflowing = linkedSignal<string, string[]>({ source: this.context, computation: () => [] });

  constructor() {
    effect(() => {
      this.context();
      this.clampEls();
      requestAnimationFrame(() => this.measure());
    });
  }

  /** Mide en pantalla qué bloques recortados tienen más texto del que se ve. */
  protected measure(): void {
    const measured = this.clampEls().map(({ nativeElement: el }) => {
      const key = el.dataset['key'] ?? '';
      const isOverflowing = this.isOpen(key) ? this.overflowing().includes(key) : el.scrollHeight > el.clientHeight + 2;
      return { key, isOverflowing };
    });
    this.overflowing.set(measured.filter(({ isOverflowing }) => isOverflowing).map(({ key }) => key));
  }

  /** Texto con formato en línea y rutas largas abreviadas (carpeta/…/archivo, ruta completa en el title). */
  protected html(text: string): string {
    return sourceCell(text);
  }

  protected isOpen(key: string): boolean {
    return this.opened().includes(key);
  }

  protected toggle(key: string): void {
    this.opened.update((opened) => (opened.includes(key) ? opened.filter((k) => k !== key) : [...opened, key]));
  }
}
