import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * Mensaje de lista vacía: título, texto y una acción opcional (el botón se proyecta con su clase,
 * p. ej. `<button class="button-primary">`).
 */
@Component({
  selector: 'app-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="empty-state">
      <h3>{{ heading() }}</h3>
      @if (text()) {
        <p>{{ text() }}</p>
      }
      <ng-content />
    </div>
  `,
  styleUrl: './empty-state.component.scss',
})
export class EmptyStateComponent {
  /** No se llama `title` para no poner un tooltip en el elemento. */
  readonly heading = input.required<string>();
  readonly text = input<string>('');
}
