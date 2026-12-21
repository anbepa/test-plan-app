import { Injectable, inject } from '@angular/core';
import { SessionService } from '@core/auth/session.service';
import { apiUrl } from './api-config';

/**
 * Cómo se resuelve el token:
 * - `required`: exige sesión; sin token lanza el error de sesión expirada (no llama a la API).
 * - `optional`: agrega el token si hay sesión; si no, envía la petición sin header
 *   (mismo criterio que `authInterceptor` para `HttpClient`).
 */
export type OwnApiAuth = 'required' | 'optional';

export interface OwnApiFetchInit extends RequestInit {
  auth?: OwnApiAuth;
}

/**
 * Camino único para las llamadas con `fetch` a la API propia (streaming SSE, que
 * `HttpClient` no cubre). Arma la URL con `apiUrl(path)` y pone `Authorization`.
 * Si el llamador ya trae `Authorization`, se respeta. El `AbortSignal` de `init` se pasa tal cual.
 */
@Injectable({ providedIn: 'root' })
export class OwnApiFetch {
  private readonly session = inject(SessionService);

  async request(path: string, init: OwnApiFetchInit = {}): Promise<Response> {
    const { auth = 'required', ...rest } = init;
    const headers = new Headers(rest.headers);
    if (!headers.has('Authorization')) {
      const token =
        auth === 'required'
          ? await this.session.requireAccessToken()
          : await this.session.getAccessToken().catch(() => null);
      if (token) headers.set('Authorization', `Bearer ${token}`);
    }
    rest.signal?.throwIfAborted();
    return fetch(apiUrl(path), { ...rest, headers });
  }
}
