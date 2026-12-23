import geminiProxy, { createGeminiProxy } from '../../../../../api/gemini-proxy';
import deepseekProxy, { createDeepseekProxy } from '../../../../../api/deepseek-proxy';
import { SESSION_REQUIRED_BODY } from '../../../../../api/_ai-session';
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
    const expected = {
      error: 'Método no permitido. Solo se aceptan peticiones POST.',
      userMessage: 'Método no permitido',
    };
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

  it('imágenes: solo descarga de Supabase por https, sin seguir redirecciones y con tope de tamaño y tiempo', async () => {
    const ok = `${SUPABASE}/storage/v1/object/public/evidencias/paso-1.png`;
    const { send, calls } = gemini((url) =>
      url === ok ? { body: 'PNG', headers: { 'content-type': 'image/png' } } : { body: { ok: true } },
    );
    const others = [
      'http://proyecto-falso.supabase.co/a.png',
      'https://otro.example.com/a.png',
      'https://proyecto-falso.supabase.co.example.com/a.png',
      'https://proyecto-falso.supabase.co@otro.example.com/a.png',
      'https://proyecto-falso.supabase.co:8443/a.png',
      'http://169.254.169.254/latest',
      'file:///etc/hosts',
      'no es una dirección',
      { href: ok },
    ];
    const parts = [{ text: 'Mira' }, ...[...others, ok].map((image_url) => ({ image_url }))];
    expect((await send(geminiBody({ contents: [{ role: 'user', parts }] }))).status).toBe(200);
    expect(calls.map((call) => call.url)).toEqual([ok, GEMINI_URL]);
    expect(calls[0].init['redirect']).toBe('error');
    expect(calls[0].init['size']).toBeGreaterThan(0);
    expect(calls[0].init.signal).toBeDefined();
    expect(JSON.parse(calls[1].init.body!).contents[0].parts.length).toBe(2);
  });

  it('imágenes: descarta lo que no es una imagen, y todas si no hay SUPABASE_URL', async () => {
    const url = `${SUPABASE}/storage/v1/object/public/evidencias/pagina.html`;
    const body = () => geminiBody({ contents: [{ role: 'user', parts: [{ text: 'Mira' }, { image_url: url }] }] });
    const html = gemini(() => ({ body: '{}', headers: { 'content-type': 'text/html' } }));
    await html.send(body());
    expect(JSON.parse(html.geminiCalls()[0].init.body!).contents[0].parts).toEqual([{ text: 'Mira' }]);

    const noEnv = gemini(() => ({ body: {} }), { GEMINI_API_KEY: 'clave-falsa' });
    await noEnv.send(body());
    expect(noEnv.calls.length).toBe(1);
  });

  it('usa el código HTTP: un número dentro del texto no cambia la causa ni provoca reintentos', async () => {
    for (const id of ['4290', '5001', '4017', '4033']) {
      const { send, geminiCalls } = gemini(() => ({
        status: 400,
        body: geminiError(400, `Solicitud ${id} rechazada`, 'INVALID_ARGUMENT'),
      }));
      const { technicalDetails } = (await send(geminiBody())).body as { technicalDetails: string };
      expect(technicalDetails).withContext(id).toContain(`Solicitud ${id} rechazada`);
      expect(geminiCalls().length).withContext(id).toBe(1);
    }
  });

  it('Gemini rechaza la clave con 400: se explica igual que un 401', async () => {
    const { send } = gemini(() => ({
      status: 400,
      body: geminiError(400, 'API key not valid. Please pass a valid API key.', 'INVALID_ARGUMENT'),
    }));
    expect(((await send(geminiBody())).body as { technicalDetails: string }).technicalDetails).toContain('Error 401');
  });

  it('sin código HTTP (fallo de red) reconoce la causa por el texto', async () => {
    const { send, geminiCalls } = gemini(() => new Error('429 Too Many Requests'));
    expect(((await send(geminiBody())).body as { technicalDetails: string }).technicalDetails).toContain('Error 429');
    expect(geminiCalls().length).toBe(3);
  });
});

/** Proxy de DeepSeek con red, entorno y reloj simulados. */
function deepseek(route: Route, env: Record<string, string> = { DEEPSEEK_API_KEY: 'clave-falsa' }) {
  const { fetch, calls } = fakeFetch(route);
  const clock = fakeClock();
  const handler = createDeepseekProxy({ fetch, env: (name) => env[name], sleep: clock.sleep, now: clock.now });
  const send = async (body: unknown) => {
    const { res, sent } = fakeVercelResponse();
    await handler({ method: 'POST', headers: {}, body } as never, res as never);
    return sent;
  };
  return { send, calls, clock };
}

const deepseekError = (message: string) => ({ error: { message, type: 'error' } });

describe('api/deepseek-proxy', () => {
  quietConsole();
  const chat = (extra: Record<string, unknown> = {}) => ({
    model: 'modelo-falso',
    messages: [{ role: 'user', content: 'Hola' }],
    ...extra,
  });

  it('sin DEEPSEEK_API_KEY responde 500 y sin messages, 400', async () => {
    const noKey = deepseek(() => ({ body: {} }), {});
    expect(await noKey.send(chat())).toEqual(
      jasmine.objectContaining({
        status: 500,
        body: {
          error: 'DEEPSEEK_API_KEY not configured',
          userMessage: 'La API key de DeepSeek no está configurada.',
          technicalDetails: 'Variable de entorno DEEPSEEK_API_KEY no encontrada',
        },
      }),
    );
    const noMessages = deepseek(() => ({ body: {} }));
    expect((await noMessages.send({ model: 'x' })).body).toEqual({
      error: 'Bad Request',
      userMessage: 'La solicitud no contiene "messages".',
      technicalDetails: 'Missing required field: messages',
    });
    expect([...noKey.calls, ...noMessages.calls].length).toBe(0);
  });

  it('respuesta correcta: envía el payload con la clave y usa el modelo configurado si falta', async () => {
    const { send, calls } = deepseek(() => ({ body: { ok: true } }), {
      DEEPSEEK_API_KEY: 'clave-falsa',
      DEEPSEEK_MODEL: 'modelo-configurado',
    });
    const sent = await send({ action: 'generar', payload: chat() });
    expect([sent.status, sent.body]).toEqual([200, { ok: true }]);
    expect(calls[0].url).toBe('https://api.deepseek.com/chat/completions');
    expect(calls[0].init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer clave-falsa',
    });
    expect(JSON.parse(calls[0].init.body!)).toEqual(chat());
    await send({ messages: [] });
    expect(JSON.parse(calls[1].init.body!).model).toBe('modelo-configurado');
  });

  it('401 y 402: explican la causa sin reintentar', async () => {
    for (const [status, sentStatus, text] of [
      [401, 500, 'Error de autenticación con DeepSeek. Verifica la API Key.'],
      [402, 402, 'La cuenta de DeepSeek no tiene saldo. Recárgala para volver a usar la IA.'],
    ] as const) {
      const { send, calls, clock } = deepseek(() => ({ status, body: deepseekError('rechazado') }));
      const sent = await send(chat());
      expect(sent.status).toBe(sentStatus);
      expect((sent.body as { userMessage: string }).userMessage).toBe(text);
      expect([calls.length, clock.sleeps.length]).toEqual([1, 0]);
    }
  });

  it('429: reintenta 3 veces esperando 4 s y 8 s', async () => {
    const { send, calls, clock } = deepseek(() => ({ status: 429, body: deepseekError('429 Too Many Requests') }));
    const sent = await send(chat());
    expect([calls.length, clock.sleeps]).toEqual([3, [4000, 8000]]);
    expect((sent.body as { technicalDetails: string }).technicalDetails).toBe('Error 429: Rate limit excedido');
  });

  it('500: reintenta 3 veces esperando 2 s y 4 s, y se recupera si una responde bien', async () => {
    const failed = { status: 500, body: deepseekError('500 Internal Server Error') };
    const down = deepseek(() => failed);
    expect((await down.send(chat())).status).toBe(500);
    expect([down.calls.length, down.clock.sleeps]).toEqual([3, [2000, 4000]]);

    const back = deepseek(replies(failed, { body: { ok: true } }));
    expect((await back.send(chat())).body).toEqual({ ok: true });
  });

  it('reconoce 429 y 500 por el código aunque el texto no los nombre, y no por un número del texto', async () => {
    for (const status of [429, 500]) {
      const { send, calls } = deepseek(() => ({ status, body: deepseekError('intenta luego') }));
      await send(chat());
      expect(calls.length).withContext(String(status)).toBe(3);
    }
    for (const id of ['4290', '5001']) {
      const { send, calls } = deepseek(() => ({ status: 400, body: deepseekError(`id ${id}`) }));
      await send(chat());
      expect(calls.length).withContext(id).toBe(1);
    }
  });

  it('deja 1 s entre peticiones seguidas', async () => {
    const { send, clock } = deepseek(() => ({ body: {} }));
    await send(chat());
    clock.advance(300);
    await send(chat());
    expect(clock.sleeps).toEqual([700]);
  });

  it('streaming: reenvía los trozos y cierra con [DONE]', async () => {
    const { send, calls } = deepseek(() => ({ chunks: ['data: uno\n\n', 'data: dos\n\n'] }));
    const sent = await send(chat({ stream: true }));
    expect(calls.length).toBe(1);
    expect(sent.headers['Content-Type']).toBe('text/event-stream; charset=utf-8');
    expect(sent.written).toEqual(['data: uno\n\n', 'data: dos\n\n', 'data: [DONE]\n\n']);
    expect(sent.ended).toBeTrue();
  });

  it('streaming: si se corta avisa al cliente y también cierra', async () => {
    const { send } = deepseek(() => ({ chunks: ['data: uno\n\n', new Error('corte')] }));
    const sent = await send(chat({ stream: true }));
    expect(sent.written[1]).toBe('data: {"error":true,"message":"corte"}\n\n');
    expect(sent.written.at(-1)).toBe('data: [DONE]\n\n');
    expect(sent.ended).toBeTrue();
  });

  it('streaming: un error conserva el código y el cuerpo de DeepSeek, con la causa si se conoce', async () => {
    const reply = deepseekError('Insufficient Balance');
    const known = await deepseek(() => ({ status: 402, body: reply })).send(chat({ stream: true }));
    expect(known.status).toBe(402);
    expect(known.body).toEqual({ ...reply, userMessage: jasmine.stringMatching('no tiene saldo') });
    const other = await deepseek(() => ({ status: 400, body: deepseekError('raro') })).send(chat({ stream: true }));
    expect([other.status, other.body]).toEqual([400, deepseekError('raro')]);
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
