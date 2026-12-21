import type { AuthSession } from '@core/auth/auth-gateway.port';

export const FAKE_USER_ID = 'user-qa-1';

/** Sesión válida de un usuario de pruebas (expira en el año 2100). */
export const FAKE_SESSION: AuthSession = {
  access_token: 'token-de-prueba',
  expires_at: 4102444800,
  user: { id: FAKE_USER_ID, email: 'qa@example.com', user_metadata: { username: 'qa' } },
};
