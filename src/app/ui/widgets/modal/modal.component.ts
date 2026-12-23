import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { BackdropDirective } from '@shared/directives/backdrop.directive';

/**
 * Marco de ventana: fondo (clic fuera o Escape cierran), diálogo accesible y cabecera con título y
 * botón de cerrar. El contenido y el pie se proyectan y conservan los estilos de la pantalla.
 */
@Component({
  selector: 'app-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BackdropDirective],
  template: `
    <div class="modal-overlay" appBackdrop (dismiss)="closed.emit()">
      <div
        class="modal-container"
        [class.modal-container--lg]="size() === 'lg'"
        role="dialog"
        aria-modal="true"
        [attr.aria-labelledby]="headingId()"
      >
        <div class="modal-header">
          <h3 data-testid="modal-title" [id]="headingId()">{{ heading() }}</h3>
          <button data-testid="modal-btn-close" type="button" class="modal-close-btn" (click)="closed.emit()">✕</button>
        </div>
        <ng-content />
      </div>
    </div>
  `,
  styleUrl: './modal.component.scss',
})
export class ModalComponent {
  /** No se llama `title` para no poner un tooltip en el elemento. */
  readonly heading = input.required<string>();
  /** Id del título, para `aria-labelledby`. */
  readonly headingId = input.required<string>();
  /** `md` = 720 px de ancho; `lg` = 820 px y 80 % del alto (selectores con lista). */
  readonly size = input<'md' | 'lg'>('md');
  readonly closed = output<void>();
}
