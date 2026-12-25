import { ErrorHandler, Injectable, inject } from '@angular/core';
import type { NavigationError } from '@angular/router';
import { logError } from '@shared/utils/log-error';
import { ToastService } from './toast.service';

/** Errores que ninguna pantalla atrapó. */
@Injectable()
export class AppErrorHandler implements ErrorHandler {
  handleError(error: unknown): void {
    logError('Error sin atrapar', error);
  }
}

/** El navegador pide un archivo de una versión anterior que ya no está publicada. */
const OUTDATED_VERSION =
  /dynamically imported module|importing a module script failed|error loading dynamically|ChunkLoadError/i;

let lastNotice = '';

/** Al publicar una versión nueva, una pestaña abierta no puede cargar pantallas: se le pide recargar. */
export function onNavigationError({ error, url }: NavigationError): void {
  if (!OUTDATED_VERSION.test(String((error as Error | undefined)?.message ?? error))) return;
  const toast = inject(ToastService);
  toast.dismiss(lastNotice);
  lastNotice = toast.show({
    message: 'Hay una versión nueva de la aplicación. Recarga la página para continuar.',
    type: 'warning',
    duration: 0,
    action: { text: 'Recargar', callback: () => window.location.assign(url) },
  });
}
