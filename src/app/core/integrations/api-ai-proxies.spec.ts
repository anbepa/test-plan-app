import geminiProxy, { createGeminiProxy } from '../../../../api/gemini-proxy';
import deepseekProxy from '../../../../api/deepseek-proxy';
import { SESSION_REQUIRED_BODY } from '../../../../api/_ai-session';
import { fakeClock, fakeFetch, fakeVercelResponse, quietConsole, type FakeReply } from './api-fakes.spec';

const SUPABASE = 'https://proyecto-falso.supabase.co';
const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=clave-falsa';
const geminiBody = (extra: Record<string, unknown> = {}) => ({
  contents: [{ role: 'user', parts: [{ text: 'Hola' }] }],
  generationConfig: { temperature: 0.2 },
  ...extra,
});
const geminiError = (code: number, message: string, status: string) => ({ error: { code, message, status } });

type Route = (url: string, init: { method?: string; body?: string }) => FakeReply | Error;

/** Proxy de Gemini con red, entorno y reloj simulados. */
function gemini(route: Route, env: Record<string, string> = { GEMINI_API_KEY: 'clave-falsa', SUPABASE_URL: SUPABASE }) {
  const { fetch, calls } = fakeFetch(route);
  const clock = fakeClock();
  const handler = createGeminiProxy({ fetch, env: (name) => env[name], sleep: clock.sleep, now: clock.now });
  const send = async (body: unknown, method = 'POST') => {
    const { res, sent } = fakeVercelResponse();
    await handler({ method, headers: {}, body } as never, res as never);
    return sent;
  };
  const geminiCalls = () => calls.filter((call) => call.url.startsWith('https://generativelanguage.googleapis.com/'));
  return { send, calls, geminiCalls, clock };
}

/** Responde en orden; repite la última respuesta. */
const replies = (...list: FakeReply[]): Route => {
  let index = 0;
  return () => list[Math.min(index++, list.length - 1)];
};

describe('api/gemini-proxy', () => {
  quietConsole();

  it('solo acepta POST, también detrás de la sesión, sin llamar a Gemini', async () => {
    const { send, calls } = gemini(() => ({ body: {} }));
    const expected = { error: 'Método no permitido. Solo se aceptan peticiones POST.', userMessage: 'Método no permitido' };
    expect(await send({}, 'GET')).toEqual(jasmine.objectContaining({ status: 405, body: expected }));

    const { res, sent } = fakeVercelResponse();
    await geminiProxy({ method: 'GET', headers: {} } as never, res as never);
    expect([sent.status, sent.body]).toEqual([405, expected]);
    expect(calls.length).toBe(0);
  });

  it('POST sin sesión de la app responde 401 antes de llegar al proxy', async () => {
    const { res, sent } = fakeVercelResponse();
    await geminiProxy({ method: 'POST', headers: {}, body: geminiBody() } as never, res as never);
    expect([sent.status, sent.body]).toEqual([401, SESSION_REQUIRED_BODY]);
  });

  it('sin GEMINI_API_KEY responde 500 con el motivo', async () => {
    const { send, calls } = gemini(() => ({ body: {} }), {});
    const sent = await send(geminiBody());
    expect(sent.status).toBe(500);
    expect(sent.body).toEqual({
      error: 'GEMINI_API_KEY not configured',
      userMessage: 'La API key de Gemini no está configurada. Contacta al administrador.',
      technicalDetails: 'Variable de entorno GEMINI_API_KEY no encontrada',
    });
    expect(calls.length).toBe(0);
  });

  it('sin contents o generationConfig responde 400', async () => {
    const { send, calls } = gemini(() => ({ body: {} }));
    for (const body of [{ generationConfig: {} }, { payload: { contents: [] } }]) {
      const sent = await send(body);
      expect(sent.status).toBe(400);
      expect(sent.body).toEqual({
        error: 'Bad Request',
        userMessage: 'La solicitud no contiene los datos necesarios (contents y generationConfig).',
        technicalDetails: 'Missing required fields: contents or generationConfig',
      });
    }
    expect(calls.length).toBe(0);
  });

  it('respuesta correcta: envía el payload a Gemini y devuelve su JSON con 200', async () => {
    const answer = { candidates: [{ content: { parts: [{ text: 'listo' }] } }] };
    const { send, calls } = gemini(() => ({ body: answer }));
    const sent = await send({ action: 'generar', payload: geminiBody() });
    expect([sent.status, sent.body]).toEqual([200, answer]);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe(GEMINI_URL);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(calls[0].init.body!)).toEqual(geminiBody());
  });

  it('401: explica la clave inválida, sin reintentar', async () => {
    const { send, geminiCalls, clock } = gemini(() => ({
      status: 401,
      body: geminiError(401, 'Request had invalid authentication credentials.', 'UNAUTHENTICATED'),
    }));
    const sent = await send(geminiBody());
    expect(sent.status).toBe(500);
    expect(sent.body).toEqual(
      jasmine.objectContaining({
        error: 'Error de autenticación con el servicio de IA. Verifica la configuración de la API key.',
        userMessage: 'Error de autenticación con el servicio de IA. Verifica la configuración de la API key.',
        technicalDetails: 'Error 401: API key inválida o no configurada',
        timestamp: jasmine.any(String),
      }),
    );
    expect(geminiCalls().length).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('402: mensaje genérico con el detalle del proveedor, sin reintentar', async () => {
    const error = geminiError(402, 'Payment required', 'FAILED_PRECONDITION');
    const { send, geminiCalls } = gemini(() => ({ status: 402, body: error }));
    const sent = await send(geminiBody());
    expect(sent.status).toBe(500);
    expect(sent.body).toEqual(
      jasmine.objectContaining({
        userMessage: 'Ocurrió un error al procesar tu solicitud. Por favor, intenta nuevamente.',
        technicalDetails: JSON.stringify(error),
      }),
    );
    expect(geminiCalls().length).toBe(1);
  });

  it('403: explica la falta de permisos', async () => {
    const { send } = gemini(() => ({ status: 403, body: geminiError(403, 'Permission denied', 'PERMISSION_DENIED') }));
    const sent = await send(geminiBody());
    expect((sent.body as { technicalDetails: string }).technicalDetails).toBe('Error 403: Acceso denegado');
  });

  it('429: reintenta 3 veces esperando 5 s y 10 s, y explica el límite', async () => {
    const { send, geminiCalls, clock } = gemini(() => ({
      status: 429,
      body: geminiError(429, 'Resource has been exhausted (e.g. check quota).', 'RESOURCE_EXHAUSTED'),
    }));
    const sent = await send(geminiBody());
    expect(geminiCalls().length).toBe(3);
    expect(clock.sleeps).toEqual([5000, 10000]);
    expect(sent.status).toBe(500);
    expect(sent.body).toEqual(
      jasmine.objectContaining({
        userMessage:
          'El servicio de IA está experimentando un alto volumen de solicitudes. Por favor, espera unos segundos e intenta nuevamente.',
        technicalDetails: 'Error 429: Rate limit excedido',
      }),
    );
  });

  it('500: reintenta con 2 s y 4 s, respetando 5 s entre peticiones', async () => {
    const { send, geminiCalls, clock } = gemini(() => ({
      status: 500,
      body: geminiError(500, 'Internal error encountered.', 'INTERNAL'),
    }));
    const sent = await send(geminiBody());
    expect(geminiCalls().length).toBe(3);
    // backoff 2000 → espera de turno 3000 → backoff 4000 → espera de turno 1000
    expect(clock.sleeps).toEqual([2000, 3000, 4000, 1000]);
    expect(sent.body).toEqual(
      jasmine.objectContaining({ technicalDetails: 'Error 500: Error interno del servidor de IA' }),
    );
  });

  it('se recupera si un reintento responde bien', async () => {
    const { send, geminiCalls } = gemini(
      replies({ status: 429, body: geminiError(429, 'quota', 'RESOURCE_EXHAUSTED') }, { body: { ok: true } }),
    );
    const sent = await send(geminiBody());
    expect([sent.status, sent.body]).toEqual([200, { ok: true }]);
    expect(geminiCalls().length).toBe(2);
  });

  it('deja 5 s entre peticiones seguidas', async () => {
    const { send, clock } = gemini(() => ({ body: { ok: true } }));
    await send(geminiBody());
    clock.advance(1200);
    await send(geminiBody());
    expect(clock.sleeps).toEqual([3800]);
  });

  it('imágenes: descarga image_url y la envía como inline_data; si la descarga falla, quita esa parte', async () => {
    const ok = `${SUPABASE}/storage/v1/object/public/evidencias/paso-1.png`;
    const missing = `${SUPABASE}/storage/v1/object/public/evidencias/no-existe.png`;
    const { send, geminiCalls } = gemini((url) => {
      if (url === ok) return { body: 'PNG', headers: { 'content-type': 'image/png' } };
      if (url === missing) return { status: 404, body: 'no' };
      return { body: { ok: true } };
    });
    const body = geminiBody({
      contents: [{ role: 'user', parts: [{ text: 'Mira' }, { image_url: ok }, { image_url: missing }] }],
    });
    expect((await send(body)).status).toBe(200);
    const sentToGemini = JSON.parse(geminiCalls()[0].init.body!);
    expect(sentToGemini.contents[0].parts).toEqual([
      { text: 'Mira' },
      { inline_data: { mime_type: 'image/png', data: btoa('PNG') } },
    ]);
  });
});

describe('api/deepseek-proxy (función publicada)', () => {
  quietConsole();

  it('solo acepta POST', async () => {
    const { res, sent } = fakeVercelResponse();
    await deepseekProxy({ method: 'GET', headers: {} } as never, res as never);
    expect([sent.status, sent.body]).toEqual([
      405,
      { error: 'Método no permitido. Solo se aceptan peticiones POST.', userMessage: 'Método no permitido' },
    ]);
  });

  it('POST sin sesión de la app responde 401 antes de llegar al proveedor', async () => {
    const { res, sent } = fakeVercelResponse();
    await deepseekProxy({ method: 'POST', headers: {}, body: { messages: [] } } as never, res as never);
    expect([sent.status, sent.body]).toEqual([401, SESSION_REQUIRED_BODY]);
  });
});
