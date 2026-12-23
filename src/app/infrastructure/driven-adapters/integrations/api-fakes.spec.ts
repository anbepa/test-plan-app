/**
 * Utilidades de las pruebas de `api/`: red simulada, respuesta de Vercel, reloj falso y los
 * globales de Node (`process.env`, `Buffer`) que esos módulos leen. Ninguna llama a servicios reales.
 */

export interface FakeReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Trozos del cuerpo en streaming; un `Error` corta el stream en ese punto. */
  chunks?: (string | Error)[];
}

export interface FakeCall {
  url: string;
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; [key: string]: unknown };
}

/** Cuerpo binario mínimo (lo que usan los módulos de un `Buffer` de node-fetch). */
export function fakeBuffer(text: string) {
  return { length: text.length, toString: (encoding?: string) => (encoding === 'base64' ? btoa(text) : text) };
}

async function* streamOf(chunks: (string | Error)[]) {
  for (const chunk of chunks) {
    if (chunk instanceof Error) throw chunk;
    yield chunk;
  }
}

/** Respuesta con la forma de la de node-fetch. */
export function fakeResponse({ status = 200, body = {}, headers = {}, chunks }: FakeReply) {
  const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => text,
    buffer: async () => fakeBuffer(text),
    body: chunks ? streamOf(chunks) : undefined,
  };
}

/** `fetch` simulado: guarda cada llamada y responde según la URL. Un `Error` devuelto se lanza (fallo de red). */
export function fakeFetch(route: (url: string, init: FakeCall['init']) => FakeReply | Error | Promise<FakeReply | Error>) {
  const calls: FakeCall[] = [];
  const fetch = async (url: string, init: FakeCall['init'] = {}) => {
    calls.push({ url, init });
    const reply = await route(url, init);
    if (reply instanceof Error) throw reply;
    return fakeResponse(reply);
  };
  return { fetch, calls };
}

/** Respuesta de Vercel simulada: código, JSON, cabeceras y lo escrito en streaming. */
export function fakeVercelResponse() {
  const sent = {
    status: undefined as number | undefined,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    written: [] as string[],
    ended: false,
  };
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: unknown) {
      sent.body = body;
      return res;
    },
    setHeader(name: string, value: string) {
      sent.headers[name] = String(value);
    },
    write(chunk: unknown) {
      sent.written.push(String(chunk));
      return true;
    },
    end() {
      sent.ended = true;
    },
    flushHeaders() {},
  };
  return { res, sent };
}

/** Reloj falso: `sleep` no espera, solo avanza la hora y anota cuánto se pidió esperar. */
export function fakeClock(start = 1_000_000) {
  let time = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

/** `process.env` y `Buffer` (globales de Node) solo mientras corre cada prueba del bloque. */
export function useNodeGlobals(env: Record<string, string> = {}): () => Record<string, string | undefined> {
  const g = globalThis as { process?: unknown; Buffer?: unknown };
  let saved: { process?: unknown; Buffer?: unknown; hadProcess: boolean; hadBuffer: boolean };
  beforeEach(() => {
    saved = { process: g.process, Buffer: g.Buffer, hadProcess: 'process' in g, hadBuffer: 'Buffer' in g };
    g.process = { env: { ...env }, versions: {} };
    g.Buffer ??= { from: (text: string) => fakeBuffer(text) };
  });
  afterEach(() => {
    if (saved.hadProcess) g.process = saved.process;
    else delete g.process;
    if (saved.hadBuffer) g.Buffer = saved.Buffer;
    else delete g.Buffer;
  });
  return () => (g.process as { env: Record<string, string | undefined> }).env;
}

/** Silencia los registros de consola de los módulos del servidor durante el bloque. */
export function quietConsole(): void {
  beforeEach(() => {
    spyOn(console, 'log');
    spyOn(console, 'warn');
    spyOn(console, 'error');
  });
}
