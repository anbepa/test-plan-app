import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  SESSION_CHECK_FAILED_BODY,
  SESSION_REQUIRED_BODY,
  withSession,
} from '../../../../api/_ai-session';
import { SessionService } from '@core/auth/session.service';
import { GeminiClientService } from '@core/ai/gemini-client.service';
import { authInterceptor } from './auth.interceptor';
import { API, apiUrl } from './api-config';

type Headers = Record<string, string | string[] | undefined>;

/** Respuesta simulada de Vercel: guarda el status y el body enviados. */
function fakeResponse() {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      sent.status = code;
      return {
        json(body: unknown) {
          sent.body = body;
          return res;
        },
      };
    },
  };
  return { res, sent };
}

/** Handler del proxy simulado: representa la llamada al proveedor de IA. */
function fakeProvider() {
  return jasmine.createSpy('proveedor').and.callFake((_req: unknown, res: ReturnType<typeof fakeResponse>['res']) =>
    res.status(200).json({ choices: [{ message: { content: 'ok' } }] }),
  );
}

const unauthorized = () => Promise.reject(Object.assign(new Error('Sesión inválida'), { status: 401 }));
const post = (headers: Headers = {}) => ({ method: 'POST', headers });

describe('Backend proxies de IA · exigen sesión de la app', () => {
  it('sin Authorization responde 401 y no llama al proveedor ni a la validación', async () => {
    const provider = fakeProvider();
    const authenticate = jasmine.createSpy('authenticate').and.resolveTo({ id: 'u1' });
    const { res, sent } = fakeResponse();

    await withSession(provider, authenticate)(post(), res);

    expect(sent).toEqual({ status: 401, body: SESSION_REQUIRED_BODY });
    expect(provider).not.toHaveBeenCalled();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('con un token inválido o vencido responde 401 y no llama al proveedor', async () => {
    const provider = fakeProvider();
    const { res, sent } = fakeResponse();

    await withSession(provider, unauthorized)(post({ authorization: 'Bearer vencido' }), res);

    expect(sent).toEqual({ status: 401, body: SESSION_REQUIRED_BODY });
    expect(provider).not.toHaveBeenCalled();
  });

  it('con un token válido deja pasar la petición y devuelve la misma respuesta del proveedor', async () => {
    const provider = fakeProvider();
    const authenticate = jasmine.createSpy('authenticate').and.resolveTo({ id: 'u1' });
    const request = post({ authorization: 'Bearer valido' });
    const { res, sent } = fakeResponse();

    await withSession(provider, authenticate)(request, res);

    expect(authenticate).toHaveBeenCalledOnceWith(request.headers);
    expect(provider).toHaveBeenCalledOnceWith(request, res);
    expect(sent).toEqual({ status: 200, body: { choices: [{ message: { content: 'ok' } }] } });
  });

  it('OPTIONS y otros métodos pasan sin validar (el handler responde como siempre)', async () => {
    const authenticate = jasmine.createSpy('authenticate');
    const handler = jasmine
      .createSpy('handler')
      .and.callFake((_req: unknown, res: ReturnType<typeof fakeResponse>['res']) =>
        res.status(405).json({ error: 'Método no permitido' }),
      );
    const { res, sent } = fakeResponse();

    await withSession(handler, authenticate)({ method: 'OPTIONS', headers: {} }, res);

    expect(authenticate).not.toHaveBeenCalled();
    expect(sent.status).toBe(405);
  });

  it('si la validación falla por configuración del servidor responde 500, no 401', async () => {
    const provider = fakeProvider();
    const { res, sent } = fakeResponse();
    spyOn(console, 'error');

    await withSession(provider, () => Promise.reject(new Error('Variable de entorno faltante: SUPABASE_URL')))(
      post({ authorization: 'Bearer valido' }),
      res,
    );

    expect(sent).toEqual({ status: 500, body: SESSION_CHECK_FAILED_BODY });
    expect(provider).not.toHaveBeenCalled();
  });
});

describe('GeminiClientService · llama al proxy con la sesión', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: SessionService, useValue: { getAccessToken: () => Promise.resolve('token-de-prueba') } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('usa apiUrl(API.ai.gemini) y envía Authorization: Bearer', async () => {
    const result = new Promise((resolve) =>
      TestBed.inject(GeminiClientService).callGemini('generateTextCases', { contents: [] }).subscribe(resolve),
    );
    // La cola del cliente y el interceptor son asíncronos.
    await new Promise((resolve) => setTimeout(resolve));

    const req = http.expectOne(apiUrl(API.ai.gemini));
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.get('Authorization')).toBe('Bearer token-de-prueba');
    req.flush({ candidates: [] });
    await expectAsync(result).toBeResolvedTo({ candidates: [] });
  });
});
