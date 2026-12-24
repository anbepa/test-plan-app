import { Injector, afterNextRender } from '@angular/core';

/**
 * Enfoca un campo de texto en cuanto esté en pantalla y deja el cursor al final.
 * Espera un turno más porque `ngModel` escribe el valor justo después de pintar.
 */
export function focusAfterRender(
  injector: Injector,
  find: () => HTMLTextAreaElement | HTMLInputElement | null | undefined,
): void {
  afterNextRender(
    () =>
      setTimeout(() => {
        const field = find();
        field?.focus();
        field?.setSelectionRange(field.value.length, field.value.length);
      }),
    { injector },
  );
}
