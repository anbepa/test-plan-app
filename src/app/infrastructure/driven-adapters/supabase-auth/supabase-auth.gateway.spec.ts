import { TestBed } from '@angular/core/testing';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { AuthGateway } from '@domain/models/auth/gateway/auth.gateway';
import { SupabaseAuthGateway, provideSupabaseAuth } from './supabase-auth.gateway';

function setup() {
  const calls: unknown[][] = [];
  const session = { access_token: 't', expires_at: 999, user: { id: 'u1', email: 'a@b.co' } };
  const auth = {
    getSession: async () => ({ data: { session }, error: null }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: session.user }, error: null }),
    signInWithPassword: async (args: unknown) => {
      calls.push(['signIn', args]);
      return { data: {}, error: null };
    },
    signUp: async (args: unknown) => {
      calls.push(['signUp', args]);
      return { data: { session: null }, error: null };
    },
    signOut: async (...args: unknown[]) => {
      calls.push(['signOut', ...args]);
      return { error: null };
    },
    onAuthStateChange: (cb: (e: string, s: unknown) => void) => cb('SIGNED_IN', session),
  };
  const rpc = async (name: string, args: unknown) => {
    calls.push(['rpc', name, args]);
    return { data: name === 'get_email_by_username' ? 'x@y.co' : true, error: null };
  };
  TestBed.configureTestingModule({
    providers: [{ provide: SupabaseClientService, useValue: { supabase: { auth, rpc } } }, provideSupabaseAuth()],
  });
  return { gateway: TestBed.inject(AuthGateway), calls };
}

describe('SupabaseAuthGateway', () => {
  it('provideSupabaseAuth registra el adaptador Supabase como AuthGateway', () => {
    const { gateway } = setup();
    expect(gateway instanceof SupabaseAuthGateway).toBeTrue();
  });

  it('desenvuelve sesión y usuario del proveedor', async () => {
    const { gateway } = setup();
    expect((await gateway.getSession()).data?.access_token).toBe('t');
    expect((await gateway.refreshSession()).data).toBeNull();
    expect((await gateway.getUser()).data?.id).toBe('u1');
  });

  it('signUp pasa la metadata en options.data y signIn email/clave', async () => {
    const { gateway, calls } = setup();
    await gateway.signUp({ email: 'a@b.co', password: 'p', metadata: { username: 'ana' } });
    await gateway.signInWithPassword('a@b.co', 'p');
    expect(calls).toContain(['signUp', { email: 'a@b.co', password: 'p', options: { data: { username: 'ana' } } }]);
    expect(calls).toContain(['signIn', { email: 'a@b.co', password: 'p' }]);
  });

  it('signOut respeta el scope y sin scope usa el predeterminado', async () => {
    const { gateway, calls } = setup();
    await gateway.signOut('local');
    await gateway.signOut();
    expect(calls).toContain(['signOut', { scope: 'local' }]);
    expect(calls).toContain(['signOut']);
  });

  it('usa las rpc de nombre de usuario', async () => {
    const { gateway, calls } = setup();
    expect((await gateway.emailByUsername('ana')).data).toBe('x@y.co');
    expect((await gateway.isUsernameAvailable('ana')).data).toBeTrue();
    expect(calls).toContain(['rpc', 'get_email_by_username', { p_username: 'ana' }]);
    expect(calls).toContain(['rpc', 'is_username_available', { p_username: 'ana' }]);
  });

  it('reenvía los cambios de sesión', () => {
    const { gateway } = setup();
    let seen = '';
    gateway.onAuthStateChange((event, s) => (seen = `${event}:${s?.user.id}`));
    expect(seen).toBe('SIGNED_IN:u1');
  });
});
