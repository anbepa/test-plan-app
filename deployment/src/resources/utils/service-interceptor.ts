import { Page } from '@playwright/test';
import { FAKE_SESSION, FAKE_USER } from '../mocks/session.mock';

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
};

/** Responde un servicio con datos inventados. */
export async function serviceInterceptor(page: Page, url: string | RegExp, json: unknown, status = 200): Promise<void> {
  await page.route(url, (route) => route.fulfill({ status, json, headers: CORS }));
}

/**
 * Red cerrada: la app carga sus propios archivos y todo servicio responde vacío.
 * Cada prueba agrega después, con `serviceInterceptor`, los datos que necesita.
 */
export async function closeNetwork(page: Page): Promise<void> {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const isApp = ['localhost', '127.0.0.1'].includes(url.hostname) && !url.pathname.startsWith('/api/');
    if (isApp) return route.fallback();
    const isData = url.pathname.startsWith('/api/') || /\/(rest|auth|storage)\/v1\//.test(url.pathname);
    return isData ? route.fulfill({ status: 200, json: [], headers: CORS }) : route.abort();
  });
  await serviceInterceptor(page, '**/auth/v1/user', FAKE_USER);
}

/** Deja la sesión inventada en el navegador antes de abrir la app. */
export async function startSession(page: Page): Promise<void> {
  await page.addInitScript((session) => {
    const read = Storage.prototype.getItem;
    // La clave depende del proyecto de Supabase con que se compiló la app: se responde a cualquiera.
    Storage.prototype.getItem = function (key: string) {
      return /^sb-.*-auth-token$/.test(key) ? JSON.stringify(session) : read.call(this, key);
    };
  }, FAKE_SESSION);
}
