/**
 * Puerto de identidad: lo único que `AuthService` y `SessionService` necesitan del
 * proveedor de autenticación. Hoy lo implementa Supabase Auth
 * (`core/auth/supabase/supabase-auth.gateway.ts`); en la migración se cambia el
 * proveedor en `app.config.ts` (Azure AD / Keycloak) sin tocar a quien lo usa.
 *
 * Los errores se devuelven tal cual los da el proveedor (no se traducen) para no
 * cambiar los mensajes que ve el usuario.
 */

export interface AuthUser {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
}

export interface AuthSession {
  access_token: string;
  /** Segundos desde epoch. */
  expires_at?: number;
  user: AuthUser;
}

export type AuthEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'USER_UPDATED' | 'TOKEN_REFRESHED' | (string & {});

export interface SignUpInput {
  email: string;
  password: string;
  metadata: Record<string, unknown>;
}

export interface AuthResult<T> {
  data: T;
  error: Error | null;
}

export abstract class AuthGateway {
  /** Sesión guardada en el navegador (sin validar contra el servidor). */
  abstract getSession(): Promise<AuthResult<AuthSession | null>>;
  abstract refreshSession(): Promise<AuthResult<AuthSession | null>>;
  /** Usuario validado contra el proveedor (va a la red). */
  abstract getUser(): Promise<AuthResult<AuthUser | null>>;
  abstract signInWithPassword(email: string, password: string): Promise<{ error: Error | null }>;
  abstract signUp(input: SignUpInput): Promise<AuthResult<{ session: AuthSession | null }>>;
  /** `local`: solo este navegador. Sin `scope`: el predeterminado del proveedor. */
  abstract signOut(scope?: 'local' | 'global'): Promise<{ error: Error | null }>;
  abstract onAuthStateChange(callback: (event: AuthEvent, session: AuthSession | null) => void): void;
  /** Email asociado a un nombre de usuario (`null` si no existe). */
  abstract emailByUsername(username: string): Promise<AuthResult<string | null>>;
  abstract isUsernameAvailable(username: string): Promise<AuthResult<boolean | null>>;
}
