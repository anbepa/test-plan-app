import { Injectable, inject, signal } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { AuthGateway, type AuthSession, type AuthUser } from '@domain/models/auth/gateway/auth.gateway';
import { logError, logWarning } from '@shared/utils/log-error';

/** Alias conservados para no cambiar la API pública. */
export type Session = AuthSession;
export type User = AuthUser;

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly gateway = inject(AuthGateway);
  private readonly sessionSubject = new BehaviorSubject<Session | null>(null);
  private readonly userSubject = new BehaviorSubject<User | null>(null);
  private readonly loadingSubject = new BehaviorSubject<boolean>(true);
  private sessionReadInFlight: Promise<Session | null> | null = null;
  readonly user$ = this.userSubject.asObservable();
  readonly loading$ = this.loadingSubject.asObservable();
  /** La sesión terminó sin que el usuario la cerrara (venció o fue revocada). */
  readonly sessionEnded = signal(false);

  constructor() {
    this.initialize().catch((error) => {
      logError('Error inicializando autenticación', error);
      this.loadingSubject.next(false);
    });
    this.gateway.onAuthStateChange((event, session) => {
      // `signOut()` limpia el estado antes de avisar: si aún hay sesión, no la cerró el usuario.
      if (event === 'SIGNED_OUT' && this.sessionSubject.value) this.sessionEnded.set(true);
      else if (session) this.sessionEnded.set(false);
      this.sessionSubject.next(session);
      this.userSubject.next(session?.user ?? null);
      this.loadingSubject.next(false);
    });
  }

  get user(): User | null {
    return this.userSubject.value;
  }

  async ensureSession(): Promise<boolean> {
    if (this.isSessionUsable(this.sessionSubject.value)) {
      return true;
    }

    const session = await this.readSessionSafely('validando sesión');
    this.sessionSubject.next(session);
    this.userSubject.next(session?.user ?? null);
    return !!session?.user;
  }

  /**
   * Inicia sesión usando nombre de usuario.
   * Internamente resuelve el email via RPC y usa signInWithPassword de Supabase.
   * Los mensajes de error son genéricos para evitar enumeración de usuarios.
   */
  async signInWithUsername(username: string, password: string): Promise<void> {
    const usernameError = this.validateUsername(username);
    if (usernameError) {
      throw new Error(usernameError);
    }

    // Resolución segura: la función RPC retorna NULL si no existe el usuario,
    // lo que produce el mismo error de Supabase que una contraseña incorrecta.
    const { data: emailData, error: rpcError } = await this.gateway.emailByUsername(username.trim().toLowerCase());

    if (rpcError) {
      throw new Error('No fue posible autenticarte. Intenta de nuevo.');
    }

    // Si el username no existe, usamos un email ficticio para normalizar el tiempo
    // de respuesta y no revelar si el usuario existe o no.
    const resolvedEmail = emailData ?? `${Date.now()}@no-reply.invalid`;

    const { error } = await this.gateway.signInWithPassword(resolvedEmail, password);

    if (error) {
      // Mensaje genérico para no revelar si el username existe o la clave es incorrecta
      throw new Error('Usuario o contraseña incorrectos.');
    }
  }

  async signOut(): Promise<void> {
    // Limpiar el estado local PRIMERO para que la UI reaccione al instante.
    // Antes se esperaba el round-trip global de Supabase (revoca la sesion en
    // todos los dispositivos), lo que hacia que el boton pareciera no responder
    // durante varios segundos si la red estaba lenta.
    this.sessionSubject.next(null);
    this.userSubject.next(null);

    try {
      // scope 'local' elimina el token de este navegador de inmediato,
      // sin depender de una llamada de red que invalide sesiones globales.
      const { error } = await this.gateway.signOut('local');
      if (error) {
        // No relanzamos: la sesion local ya se limpio arriba; solo lo registramos.
        logWarning('signOut: el proveedor devolvio un error, pero la sesion local ya se cerro.', error);
      }
    } catch (err) {
      // Errores de red no deben impedir el cierre de sesion local.
      logWarning('signOut: fallo la llamada remota, la sesion local se cerro igualmente.', err);
    }
  }

  getDisplayName(user: User | null): string {
    if (!user) {
      return '';
    }

    const metadata = (user.user_metadata ?? {}) as Record<string, string | undefined>;
    return metadata['full_name'] || metadata['name'] || metadata['user_name'] || user.email || 'Usuario';
  }

  getAvatarUrl(user: User | null): string {
    if (!user) {
      return '';
    }

    const metadata = (user.user_metadata ?? {}) as Record<string, string | undefined>;
    return metadata['avatar_url'] || metadata['picture'] || '';
  }

  /**
   * Valida el formato de un nombre de usuario (público para uso en UI).
   * Reglas: 2–20 caracteres, solo letras, números y guión bajo (_).
   * No puede comenzar ni terminar con guión bajo.
   */
  public validateUsername(username: string): string | null {
    const trimmed = username?.trim() ?? '';

    if (!trimmed) {
      return 'Ingresa un nombre de usuario.';
    }

    if (trimmed.length < 2) {
      return 'El nombre de usuario debe tener al menos 2 caracteres.';
    }

    if (trimmed.length > 20) {
      return 'El nombre de usuario no puede superar 20 caracteres.';
    }

    if (!/^[a-z0-9_]+$/i.test(trimmed)) {
      return 'Solo se permiten letras, números y guión bajo (_).';
    }

    if (trimmed.startsWith('_') || trimmed.endsWith('_')) {
      return 'El nombre de usuario no puede empezar ni terminar con guión bajo.';
    }

    return null;
  }

  private async initialize(): Promise<void> {
    const session = await this.readSessionSafely('obteniendo sesión inicial');
    this.sessionSubject.next(session);
    this.userSubject.next(session?.user ?? null);
    this.loadingSubject.next(false);
  }

  private async readSessionSafely(context: string): Promise<Session | null> {
    if (this.sessionReadInFlight) {
      return this.sessionReadInFlight;
    }

    this.sessionReadInFlight = (async () => {
      try {
        const result = await this.gateway.getSession();
        if (result.error) {
          logError(`Error ${context}:`, result.error);
          return null;
        }

        let session = result.data;

        // Sin sesión guardada (nadie ha ingresado) no hay nada que renovar.
        if (!session) return null;

        if (this.isSessionUsable(session)) {
          return session;
        }

        const refreshed = await this.gateway.refreshSession();
        if (refreshed.error) {
          logError(`Error ${context} al refrescar sesión:`, refreshed.error);
          return null;
        }

        session = refreshed.data;
        if (this.isSessionUsable(session)) {
          return session;
        }

        const userResult = await this.gateway.getUser();
        if (userResult.error) {
          logError(`Error ${context} al validar usuario:`, userResult.error);
          return null;
        }

        return userResult.data && session ? session : null;
      } catch (caughtError) {
        logError(`Error ${context} (excepción):`, caughtError);
        return null;
      } finally {
        this.sessionReadInFlight = null;
      }
    })();

    return this.sessionReadInFlight;
  }

  private isSessionUsable(session: Session | null): boolean {
    if (!session?.user || !session.access_token) {
      return false;
    }

    if (!session.expires_at) {
      return true;
    }

    return session.expires_at * 1000 > Date.now() + 60_000;
  }
}
