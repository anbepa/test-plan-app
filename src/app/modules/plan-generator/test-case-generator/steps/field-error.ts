import { NgModel } from '@angular/forms';

/** El error de un campo se muestra cuando el usuario ya pasó por él. */
export function showsError(field: NgModel): boolean {
  return !!field.invalid && !!(field.dirty || field.touched);
}
