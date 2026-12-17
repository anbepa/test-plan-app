import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { from, switchMap } from 'rxjs';
import { SessionService } from '@core/auth/session.service';
import { isOwnApiUrl } from './api-config';

/**
 * Agrega `Authorization: Bearer <token>` a las llamadas a la API propia (`apiBaseUrl`)
 * que aún no lo traen. Las llamadas a otros dominios no se tocan.
 *
 * Hoy los servicios ya ponen el header ellos mismos; esto deja lista la ruta única
 * para cuando la API sea el BFF y los servicios dejen de armar headers.
 * Si no hay sesión, deja pasar la petición sin header (el backend responderá 401).
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  if (req.headers.has('Authorization') || !isOwnApiUrl(req.url)) {
    return next(req);
  }
  const session = inject(SessionService);
  return from(session.getAccessToken().catch(() => null)).pipe(
    switchMap((token) => next(token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req)),
  );
};
