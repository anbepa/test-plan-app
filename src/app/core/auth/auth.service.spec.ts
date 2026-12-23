import { TestBed } from '@angular/core/testing';
import { AuthGateway, type AuthEvent, type AuthSession } from '@domain/models/auth/gateway/auth.gateway';
import { FAKE_SESSION } from '../../../testing/fixtures/session.fixture';
import { AuthService } from './auth.service';

describe('AuthService: primera visita', () => {
  it('sin sesión guardada no intenta renovarla ni escribe errores', async () => {
    const refreshSession = jasmine.createSpy('refreshSession');
    const gateway = {
      onAuthStateChange: () => undefined,
      getSession: async () => ({ data: null, error: null }),
      refreshSession,
    };
    TestBed.configureTestingModule({ providers: [{ provide: AuthGateway, useValue: gateway }] });
    const error = spyOn(console, 'error');
    TestBed.inject(AuthService);
    await new Promise((resolve) => setTimeout(resolve));
    expect(refreshSession).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('AuthService: fin de la sesión', () => {
  let emit: (event: AuthEvent, session: AuthSession | null) => void;
  let service: AuthService;

  beforeEach(async () => {
    const gateway = {
      onAuthStateChange: (callback: typeof emit) => (emit = callback),
      getSession: async () => ({ data: FAKE_SESSION, error: null }),
      signOut: async () => {
        emit('SIGNED_OUT', null);
        return { error: null };
      },
    };
    TestBed.configureTestingModule({ providers: [{ provide: AuthGateway, useValue: gateway }] });
    service = TestBed.inject(AuthService);
    await new Promise((resolve) => setTimeout(resolve));
    emit('SIGNED_IN', FAKE_SESSION);
  });

  it('avisa si la sesión venció o fue revocada', () => {
    emit('SIGNED_OUT', null);
    expect(service.sessionEnded()).toBeTrue();
  });

  it('no avisa si el usuario cerró la sesión', async () => {
    await service.signOut();
    expect(service.sessionEnded()).toBeFalse();
  });

  it('quita el aviso al volver a ingresar', () => {
    emit('SIGNED_OUT', null);
    emit('SIGNED_IN', FAKE_SESSION);
    expect(service.sessionEnded()).toBeFalse();
  });
});
