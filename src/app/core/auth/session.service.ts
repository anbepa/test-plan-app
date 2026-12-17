import { Injectable, inject } from '@angular/core';
import { HttpHeaders } from '@angular/common/http';
import { SupabaseClientService } from '../database/supabase-client.service';

/** Evento de cambio de sesión, independiente del proveedor de identidad. */
export type SessionChangeEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'USER_UPDATED' | 'TOKEN_REFRESHED' | 'OTHER';

export const SESSION_EXPIRED_MESSAGE = 'Sesión inválida o expirada. Inicia sesión nuevamente.';

const REFRESH_MARGIN_MS = 60_000;

export interface SessionTokenOptions {
  /** Cierra la sesión local si no se pudo obtener un token. */
  signOutOnFailure?: boolean;
  /** Mensaje del error cuando no hay sesión. */
  message?: string;
}

/**
 * Puerta única a la sesión del usuario: token de acceso e id del usuario.
 *
 * Es el único lugar (junto con `AuthService`, que hace login/registro) que conoce
 * el proveedor de identidad. Hoy es Supabase Auth; en la migración se cambia la
 * implementación de esta clase (Azure AD / Keycloak) sin tocar a quien la usa.
 */
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get auth() {
    return this.supabaseClient.supabase.auth;
  }

  /** Token de acceso vigente; lo renueva si vence en menos de 1 minuto. `null` si no hay sesión. */
  async getAccessToken(): Promise<string | null> {
    const { data, error } = await this.auth.getSession();
    let session = data?.session ?? null;
    const expiring = !!session?.expires_at && session.expires_at * 1000 <= Date.now() + REFRESH_MARGIN_MS;
    if ((!session?.access_token || expiring) && !error) {
      const refreshed = await this.auth.refreshSession();
      session = refreshed.data?.session ?? null;
    }
    return session?.access_token ?? null;
  }

  /** Igual que `getAccessToken`, pero falla si no hay sesión (opcionalmente la cierra). */
  async requireAccessToken(options: SessionTokenOptions = {}): Promise<string> {
    const token = await this.getAccessToken();
    if (!token) {
      if (options.signOutOnFailure) await this.auth.signOut().catch(() => undefined);
      throw new Error(options.message ?? SESSION_EXPIRED_MESSAGE);
    }
    return token;
  }

  /** Headers con `Authorization: Bearer <token>` (más los extra) para la API propia. */
  async authHeaders(extra: Record<string, string> = {}, options: SessionTokenOptions = {}): Promise<HttpHeaders> {
    const token = await this.requireAccessToken(options);
    return new HttpHeaders({ Authorization: `Bearer ${token}`, ...extra });
  }

  /** Fuerza la renovación del token (p. ej. tras un 401). */
  async refresh(): Promise<string | null> {
    try {
      const { data } = await this.auth.refreshSession();
      return data?.session?.access_token ?? null;
    } catch {
      return null;
    }
  }

  /** Id del usuario según la sesión guardada en el navegador (sin ir a la red). `''` si no hay. */
  async sessionUserId(): Promise<string> {
    try {
      const { data } = await this.auth.getSession();
      return data?.session?.user?.id || '';
    } catch {
      return '';
    }
  }

  /** Id del usuario: primero la sesión local y, si no está, lo valida con el proveedor. */
  async currentUserId(): Promise<string | null> {
    const fromSession = await this.sessionUserId();
    if (fromSession) return fromSession;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { data, error } = await this.auth.getUser();
        if (!error && data?.user?.id) return data.user.id;
        return null;
      } catch {
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return null;
  }

  /**
   * Id del usuario validado con el proveedor (va a la red). Úsalo antes de escribir datos
   * del usuario. Lanza el error del proveedor si lo hay; `null` si no hay usuario.
   */
  async verifiedUserId(): Promise<string | null> {
    const { data, error } = await this.auth.getUser();
    if (error) throw new Error(error.message);
    return data?.user?.id ?? null;
  }

  /** Igual que `verifiedUserId`, pero falla con el mensaje indicado si no hay usuario. */
  async requireVerifiedUserId(message = SESSION_EXPIRED_MESSAGE): Promise<string> {
    let id: string | null = null;
    try {
      id = await this.verifiedUserId();
    } catch {
      id = null;
    }
    if (!id) throw new Error(message);
    return id;
  }

  /** Igual que `currentUserId`, pero falla con el mensaje indicado si no hay usuario. */
  async requireUserId(message = SESSION_EXPIRED_MESSAGE): Promise<string> {
    const id = await this.currentUserId();
    if (!id) throw new Error(message);
    return id;
  }

  /** Avisa cuando cambia la sesión (inicio, cierre, usuario actualizado…). */
  onChange(callback: (event: SessionChangeEvent, userId: string | null) => void): void {
    this.auth.onAuthStateChange((event, session) => {
      const known: SessionChangeEvent[] = ['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED', 'TOKEN_REFRESHED'];
      const mapped = (known as string[]).includes(event) ? (event as SessionChangeEvent) : 'OTHER';
      callback(mapped, session?.user?.id ?? null);
    });
  }
}
