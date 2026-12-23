import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export type LoaderSize = 'sm' | 'md';

/** Indicador de carga. El día de la migración se cambia su interior por el del sistema de diseño. */
@Component({
  selector: 'app-loader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="loader" [class.loader--sm]="size() === 'sm'" aria-hidden="true"></div>`,
  styleUrl: './loader.component.scss',
})
export class LoaderComponent {
  /** `md` = 36 px (carga de una pantalla); `sm` = 20 px (dentro de un panel). */
  readonly size = input<LoaderSize>('md');
}
