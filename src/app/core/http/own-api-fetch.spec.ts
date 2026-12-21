import { TestBed } from '@angular/core/testing';
import { SessionService, SESSION_EXPIRED_MESSAGE } from '@core/auth/session.service';
import { OwnApiFetch } from './own-api-fetch';
import { apiUrl } from './api-config';

describe('OwnApiFetch', () => {
  let token: string | null;
  let fetchSpy: jasmine.Spy;
  let api: OwnApiFetch;

  const session = {
    getAccessToken: () => Promise.resolve(token),
    requireAccessToken: () => (token ? Promise.resolve(token) : Promise.reject(new Error(SESSION_EXPIRED_MESSAGE))),
  };

  const sentHeaders = (): Headers => (fetchSpy.calls.mostRecent().args[1] as RequestInit).headers as Headers;

  beforeEach(() => {
    token = 'tok';
    fetchSpy = spyOn(window, 'fetch').and.resolveTo(new Response('{}', { status: 200 }));
    TestBed.configureTestingModule({ providers: [{ provide: SessionService, useValue: session }] });
    api = TestBed.inject(OwnApiFetch);
  });

  it('arma la URL con apiUrl y pone el token', async () => {
    await api.request('/deepseek-proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(fetchSpy.calls.mostRecent().args[0]).toBe(apiUrl('/deepseek-proxy'));
    expect(sentHeaders().get('Authorization')).toBe('Bearer tok');
    expect(sentHeaders().get('Content-Type')).toBe('application/json');
  });

  it('respeta un Authorization que ya viene', async () => {
    await api.request('/x', { headers: { Authorization: 'Bearer otro' } });
    expect(sentHeaders().get('Authorization')).toBe('Bearer otro');
  });

  it('sin sesión y auth required: error controlado y no llama a la API', async () => {
    token = null;
    await expectAsync(api.request('/x')).toBeRejectedWithError(SESSION_EXPIRED_MESSAGE);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sin sesión y auth optional: envía sin header', async () => {
    token = null;
    await api.request('/x', { auth: 'optional' });
    expect(sentHeaders().has('Authorization')).toBeFalse();
  });

  it('pasa el AbortSignal y no llama si ya está abortado', async () => {
    const ctrl = new AbortController();
    await api.request('/x', { signal: ctrl.signal });
    expect((fetchSpy.calls.mostRecent().args[1] as RequestInit).signal).toBe(ctrl.signal);
    fetchSpy.calls.reset();
    ctrl.abort();
    await expectAsync(api.request('/x', { signal: ctrl.signal })).toBeRejected();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
