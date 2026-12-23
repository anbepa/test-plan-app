import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral';

/** Etiqueta de estado con tono de color. El texto se proyecta. */
@Component({
  selector: 'app-status-tag',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="status-tag" [attr.data-tone]="tone()"><ng-content /></span>`,
  styleUrl: './status-tag.component.scss',
})
export class StatusTagComponent {
  /** Un tono sin estilo propio (p. ej. `error`) se muestra con el aspecto base, como antes. */
  readonly tone = input<StatusTone | (string & {})>('neutral');
}
