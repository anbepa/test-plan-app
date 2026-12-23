import { EnvironmentProviders, Injectable, inject, makeEnvironmentProviders } from '@angular/core';
import type { Session, User } from '@supabase/supabase-js';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import {
  AuthGateway,
  type AuthEvent,
  type AuthResult,
  type AuthSession,
  type AuthUser,
  type SignUpInput,
} from '@domain/models/auth/gateway/auth.gateway';

const toUser = (user: User | null | undefined): AuthUser | null => (user ? (user as AuthUser) : null);
const toSession = (session: Session | null | undefined): AuthSession | null =>
  session ? (session as unknown as AuthSession) : null;

/** Identidad con Supabase Auth. Llamadas movidas tal cual desde `AuthService`/`SessionService`. */
@Injectable({ providedIn: 'root' })
export class SupabaseAuthGateway implements AuthGateway {
  private readonly supabaseClient = inject(SupabaseClientService);

  private get auth() {
    return this.supabaseClient.supabase.auth;
  }

  async getSession(): Promise<AuthResult<AuthSession | null>> {
    const { data, error } = await this.auth.getSession();
    return { data: toSession(data?.session), error };
  }

  async refreshSession(): Promise<AuthResult<AuthSession | null>> {
    const { data, error } = await this.auth.refreshSession();
    return { data: toSession(data?.session), error };
  }

  async getUser(): Promise<AuthResult<AuthUser | null>> {
    const { data, error } = await this.auth.getUser();
    return { data: toUser(data?.user), error };
  }

  async signInWithPassword(email: string, password: string): Promise<{ error: Error | null }> {
    const { error } = await this.auth.signInWithPassword({ email, password });
    return { error };
  }

  async signUp(input: SignUpInput): Promise<AuthResult<{ session: AuthSession | null }>> {
    const { data, error } = await this.auth.signUp({
      email: input.email,
      password: input.password,
      options: { data: input.metadata },
    });
    return { data: { session: toSession(data?.session) }, error };
  }

  async signOut(scope?: 'local' | 'global'): Promise<{ error: Error | null }> {
    const { error } = scope ? await this.auth.signOut({ scope }) : await this.auth.signOut();
    return { error };
  }

  onAuthStateChange(callback: (event: AuthEvent, session: AuthSession | null) => void): void {
    this.auth.onAuthStateChange((event, session) => callback(event, toSession(session)));
  }

  async emailByUsername(username: string): Promise<AuthResult<string | null>> {
    const { data, error } = await this.supabaseClient.supabase.rpc('get_email_by_username', { p_username: username });
    return { data: (data as string | null) ?? null, error };
  }

  async isUsernameAvailable(username: string): Promise<AuthResult<boolean | null>> {
    const { data, error } = await this.supabaseClient.supabase.rpc('is_username_available', { p_username: username });
    return { data: (data as boolean | null) ?? null, error };
  }
}

/** Registra Supabase Auth como implementación de `AuthGateway`. */
export function provideSupabaseAuth(): EnvironmentProviders {
  return makeEnvironmentProviders([{ provide: AuthGateway, useExisting: SupabaseAuthGateway }]);
}
