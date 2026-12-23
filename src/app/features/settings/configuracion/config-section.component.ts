import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** Sección plegable de Configuración: encabezado con resumen y tarjeta con el contenido proyectado. */
@Component({
  selector: 'app-config-section',
  standalone: true,
  templateUrl: './config-section.component.html',
  styleUrl: './config-section.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfigSectionComponent {
  /** Identifica los elementos `toggle-<clave>` y `panel-<clave>`. */
  readonly sectionKey = input.required<string>();
  readonly heading = input.required<string>();
  readonly summary = input('');
  readonly open = input(false);
  /** `null` = la sección no informa si está ocupada. */
  readonly busy = input<boolean | null>(null);
  readonly toggled = output<void>();
}
