import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SessionService } from '@core/auth/session.service';
import { authInterceptor } from './auth.interceptor';

describe('authInterceptor', () => {
  let http: HttpClient;
  let ctrl: HttpTestingController;
  let token: string | null;

  beforeEach(() => {
    token = 'tok-1';
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: SessionService, useValue: { getAccessToken: async () => token } },
      ],
    });
    http = TestBed.inject(HttpClient);
    ctrl = TestBed.inject(HttpTestingController);
  });

  afterEach(() => ctrl.verify());

  const flushMicrotasks = () => new Promise((r) => setTimeout(r));

  it('agrega Bearer a la API propia', async () => {
    http.get('/api/integrations/azure-devops/connections').subscribe();
    await flushMicrotasks();
    const req = ctrl.expectOne('/api/integrations/azure-devops/connections');
    expect(req.request.headers.get('Authorization')).toBe('Bearer tok-1');
    req.flush({});
  });

  it('no toca otros dominios', async () => {
    http.get('https://dev.azure.com/org/_apis/x').subscribe();
    await flushMicrotasks();
    const req = ctrl.expectOne('https://dev.azure.com/org/_apis/x');
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({});
  });

  it('respeta un Authorization ya puesto', async () => {
    http.get('/api/x', { headers: { Authorization: 'Bearer propio' } }).subscribe();
    await flushMicrotasks();
    const req = ctrl.expectOne('/api/x');
    expect(req.request.headers.get('Authorization')).toBe('Bearer propio');
    req.flush({});
  });

  it('sin sesión deja pasar la petición sin header', async () => {
    token = null;
    http.get('/api/x').subscribe();
    await flushMicrotasks();
    const req = ctrl.expectOne('/api/x');
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({});
  });
});
