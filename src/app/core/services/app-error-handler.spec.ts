import { TestBed } from '@angular/core/testing';
import { NavigationError } from '@angular/router';
import { AppErrorHandler, onNavigationError } from './app-error-handler';
import { Toast, ToastService } from './toast.service';

describe('Errores que nadie atrapó', () => {
  let toasts: Toast[];

  beforeEach(() => {
    toasts = [];
    TestBed.inject(ToastService).toasts$.subscribe((list) => (toasts = list));
  });

  const fail = (error: unknown): void =>
    TestBed.runInInjectionContext(() => onNavigationError(new NavigationError(1, '/configuracion', error)));

  it('los escribe en la consola', () => {
    const log = spyOn(console, 'error');
    const error = new Error('x');
    new AppErrorHandler().handleError(error);
    expect(log).toHaveBeenCalledOnceWith('Error sin atrapar', error);
  });

  it('si falta un archivo de la versión anterior pide recargar, con un solo aviso', () => {
    fail(new TypeError('Failed to fetch dynamically imported module: https://app/chunk-A.js'));
    fail(new TypeError('Importing a module script failed.'));
    expect(toasts.map(({ type, duration, action }) => [type, duration, action?.text])).toEqual([
      ['warning', 0, 'Recargar'],
    ]);
    expect(toasts[0].message).toContain('Hay una versión nueva');
  });

  it('con otros errores de navegación no pide recargar', () => {
    fail(new Error('sin permiso'));
    fail(null);
    expect(toasts).toEqual([]);
  });
});
