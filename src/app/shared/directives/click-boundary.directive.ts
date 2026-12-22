import { Directive } from '@angular/core';

/**
 * Contenedor de controles dentro de una fila que también responde al clic: lo que se pulsa aquí
 * (con el ratón, Enter o Espacio) no llega a la fila.
 */
@Directive({
  selector: '[appClickBoundary]',
  host: {
    '(click)': '$event.stopPropagation()',
    '(keydown.enter)': '$event.stopPropagation()',
    '(keydown.space)': '$event.stopPropagation()',
  },
})
export class ClickBoundaryDirective {}
