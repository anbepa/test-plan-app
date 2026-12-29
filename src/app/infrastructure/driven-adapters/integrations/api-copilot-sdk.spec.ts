import type { VercelResponse } from '@vercel/node';
import { http } from '../../../../../api/_http';
import { answerChat, type ChatCall } from '../../../../../api/integrations/github-models/_chat';
import { toSdkTurn } from '../../../../../api/integrations/github-models/_sdk-messages';
import { readReply, type ChatDelta, type SdkSession } from '../../../../../api/integrations/github-models/_sdk-reply';
import {
  buildModelChain,
  type GithubChatMessage,
  pinAutoChoice,
} from '../../../../../api/integrations/github-models/_copilot';
import { ApiError } from '../../../../../api/_session';
import { fakeFetch, fakeVercelResponse, quietConsole, useNodeGlobals } from './api-fakes.spec';

const toolCall = (id: string, name: string, args = '{}') => ({
  id,
  type: 'function',
  function: { name, arguments: args },
});
const tool = (name: string) => ({
  type: 'function',
  function: { name, description: 'd', parameters: { type: 'object' } },
});

describe('Copilot con el SDK: conversación', () => {
  const question: GithubChatMessage[] = [
    { role: 'system', content: 'Eres QA.' },
    { role: 'user', content: '¿Qué planes hay?' },
  ];
  const afterTools: GithubChatMessage[] = [
    ...question,
    {
      role: 'assistant',
      content: null,
      tool_calls: [toolCall('a', 'buscar', '{"texto":"login"}'), toolCall('b', 'leer')],
    },
    { role: 'tool', tool_call_id: 'a', content: '2 planes' },
    { role: 'tool', tool_call_id: 'b', content: 'detalle' },
  ];

  it('con muchas herramientas, el modelo las ve todas: ninguna queda tras el buscador del SDK', () => {
    const tools = Array.from({ length: 40 }, (_, i) => tool(`herramienta_${i}`));
    const turn = toSdkTurn({ model: 'm', messages: question, tools });
    expect(turn.tools.length).toBe(40);
    expect(turn.tools.every((t) => t.defer === 'never')).toBeTrue();
  });

  it('separa las instrucciones de la conversación', () => {
    const turn = toSdkTurn({ model: 'm', messages: question, tools: [tool('buscar')] });
    expect(turn.system).toBe('Eres QA.');
    expect(turn.history).toEqual([{ type: 'user.message', data: { content: '¿Qué planes hay?' } }]);
    expect(turn.tools).toEqual([
      { name: 'buscar', description: 'd', parameters: { type: 'object' }, skipPermission: true, defer: 'never' },
    ]);
  });

  it('carga las herramientas ya usadas con su resultado, sin agregar mensajes', () => {
    const turn = toSdkTurn({ model: 'm', messages: afterTools });
    expect(turn.history.map((event) => event.type)).toEqual([
      'user.message',
      'assistant.message',
      'tool.execution_start',
      'tool.execution_complete',
      'tool.execution_start',
      'tool.execution_complete',
    ]);
    expect(turn.history[3].data).toEqual({ toolCallId: 'a', success: true, result: { content: '2 planes' } });
  });

  it('la conversación de un paso es el comienzo de la del siguiente (así sirve la caché)', () => {
    const step = toSdkTurn({ model: 'm', messages: afterTools });
    const next = toSdkTurn({
      model: 'm',
      messages: [
        ...afterTools,
        { role: 'assistant', content: 'Miro otro.', tool_calls: [toolCall('a', 'leer')] },
        { role: 'tool', tool_call_id: 'a', content: 'otro detalle' },
      ],
    });
    expect(next.history.slice(0, step.history.length)).toEqual(step.history);
    // El mismo id en otro paso conserva su propio resultado.
    expect(next.history[next.history.length - 1].data).toEqual(
      jasmine.objectContaining({ result: { content: 'otro detalle' } }),
    );
  });

  it('una herramienta sin resultado o con argumentos cortados no rompe la conversación', () => {
    const turn = toSdkTurn({
      model: 'm',
      messages: [...question, { role: 'assistant', content: '', tool_calls: [toolCall('a', 'buscar', '{"tex')] }],
    });
    expect(turn.history[2].data).toEqual({ toolCallId: 'a', toolName: 'buscar', arguments: {} });
    expect(turn.history[3].data).toEqual({ toolCallId: 'a', success: false, result: { content: 'Sin resultado.' } });
  });

  it('la herramienta obligatoria se ofrece sola y se pide en un mensaje', () => {
    const turn = toSdkTurn({
      model: 'm',
      messages: question,
      tools: [tool('buscar'), tool('answer')],
      tool_choice: { type: 'function', function: { name: 'answer' } },
    });
    expect(turn.tools.map((t) => t.name)).toEqual(['answer']);
    const last = turn.history[turn.history.length - 1];
    expect(last.type === 'user.message' && last.data.content).toContain('`answer`');
  });

  it('la respuesta en JSON se pide en las instrucciones', () => {
    const turn = toSdkTurn({ model: 'm', messages: question, response_format: { type: 'json_object' } });
    expect(turn.system).toContain('objeto JSON válido');
  });
});

describe('Copilot con el SDK: respuesta', () => {
  /** Sesión simulada: al pedir la respuesta emite los eventos dados. */
  function sessionWith(...events: [string, unknown][]): SdkSession {
    let handler: (event: { type: string; data: unknown }) => void = () => {};
    return {
      on: (fn) => {
        handler = fn;
        return () => (handler = () => {});
      },
      answer: async () => events.forEach(([type, data]) => handler({ type, data })),
    };
  }

  it('entrega el texto por partes y el consumo', async () => {
    const deltas: ChatDelta[] = [];
    const onThinking = jasmine.createSpy('onThinking');
    const session = sessionWith(
      ['assistant.reasoning_delta', { deltaContent: 'mmm' }],
      ['assistant.message_delta', { deltaContent: 'Hola ' }],
      ['assistant.message_delta', { deltaContent: 'QA' }],
      [
        'assistant.usage',
        {
          model: 'm',
          inputTokens: 10,
          outputTokens: 4,
          cacheReadTokens: 6,
          finishReason: 'stop',
          reasoningEffort: 'low',
        },
      ],
      ['assistant.message', { content: 'Hola QA', toolRequests: [] }],
    );
    const reply = await readReply(session, { timeoutMs: 1000, onDelta: (d) => deltas.push(d), onThinking });
    expect(deltas).toEqual([{ content: 'Hola ' }, { content: 'QA' }]);
    expect(onThinking).toHaveBeenCalledTimes(1);
    expect(reply).toEqual({
      model: 'm',
      content: 'Hola QA',
      toolCalls: [],
      finishReason: 'stop',
      usage: {
        prompt_tokens: 10,
        completion_tokens: 4,
        total_tokens: 14,
        prompt_tokens_details: { cached_tokens: 6 },
      },
      effort: 'low',
    });
  });

  it('las herramientas llegan una sola vez, por partes o completas', async () => {
    const deltas: ChatDelta[] = [];
    const session = sessionWith(
      ['assistant.tool_call_delta', { toolCallId: 'a', toolName: 'buscar', inputDelta: '{"t":' }],
      ['assistant.tool_call_delta', { toolCallId: 'a', inputDelta: '"x"}' }],
      [
        'assistant.message',
        {
          content: '',
          toolRequests: [
            { toolCallId: 'a', name: 'buscar', arguments: { t: 'x' } },
            { toolCallId: 'b', name: 'leer', arguments: {} },
          ],
        },
      ],
    );
    const reply = await readReply(session, { timeoutMs: 1000, onDelta: (d) => deltas.push(d) });
    expect(deltas.map((d) => [d.tool_calls?.[0].index, d.tool_calls?.[0].function.arguments])).toEqual([
      [0, '{"t":'],
      [0, '"x"}'],
      [1, '{}'],
    ]);
    expect(reply.finishReason).toBe('tool_calls');
    expect(reply.toolCalls.map((call) => call.function)).toEqual([
      { name: 'buscar', arguments: '{"t":"x"}' },
      { name: 'leer', arguments: '{}' },
    ]);
  });

  it('una herramienta sin argumentos no se une con la que llegó por partes', async () => {
    const deltas: ChatDelta[] = [];
    const session = sessionWith(
      ['assistant.tool_call_delta', { toolCallId: 'b', toolName: 'ejecuciones', inputDelta: '{"top":5}' }],
      [
        'assistant.message',
        {
          content: '',
          // El proveedor no avisa la que no lleva argumentos, y puede ir de primera.
          toolRequests: [
            { toolCallId: 'a', name: 'planes', arguments: {} },
            { toolCallId: 'b', name: 'ejecuciones', arguments: { top: 5 } },
          ],
        },
      ],
    );
    await readReply(session, { timeoutMs: 1000, onDelta: (d) => deltas.push(d) });
    const calls = deltas.flatMap((d) => d.tool_calls ?? []).map((c) => [c.index, c.function.name]);
    expect(calls).toEqual([
      [0, 'ejecuciones'],
      [1, 'planes'],
    ]);
  });

  it('avisa si la respuesta se cortó por largo', async () => {
    const session = sessionWith(
      ['assistant.usage', { finishReason: 'max_tokens' }],
      ['assistant.message', { content: 'a medias' }],
    );
    expect((await readReply(session, { timeoutMs: 1000 })).finishReason).toBe('length');
  });

  const failures: [string, unknown, number][] = [
    ['model.call_failure', { statusCode: 429, retryAttempt: 0 }, 429],
    ['model.call_failure', { statusCode: 402, retryAttempt: 0 }, 429],
    ['model.call_failure', { statusCode: 401, retryAttempt: 0 }, 401],
    ['model.call_failure', { statusCode: 503, retryAttempt: 0 }, 502],
    ['model.call_failure', { retryAttempt: 2 }, 502],
    ['session.error', { errorType: 'quota', message: 'x' }, 429],
    ['session.error', { message: 'Authorization error. Your credentials may be expired or invalid.' }, 403],
    ['session.error', { statusCode: 404, message: 'x' }, 404],
    ['session.error', { errorType: 'authentication', message: '(403): API rate limit exceeded for user ID 1' }, 429],
    ['session.error', { statusCode: 400, message: 'The requested model is not supported.' }, 502],
  ];
  for (const [type, data, status] of failures) {
    it(`${type} ${JSON.stringify(data)} → ${status}`, async () => {
      await expectAsync(readReply(sessionWith([type, data]), { timeoutMs: 1000 })).toBeRejectedWith(
        jasmine.objectContaining({ status }),
      );
    });
  }

  it('un corte de red que el SDK aún puede reintentar no falla todavía', async () => {
    const session = sessionWith(['model.call_failure', { retryAttempt: 0 }], ['assistant.message', { content: 'ok' }]);
    expect((await readReply(session, { timeoutMs: 1000 })).content).toBe('ok');
  });

  it('sin respuesta a tiempo → 504', async () => {
    await expectAsync(readReply(sessionWith(), { timeoutMs: 5 })).toBeRejectedWith(
      jasmine.objectContaining({ status: 504 }),
    );
  });
});

describe('Copilot: SDK con respaldo directo', () => {
  const env = useNodeGlobals();
  quietConsole();
  const originalFetch = http.fetch;
  afterEach(() => (http.fetch = originalFetch));

  const call = (extra: Partial<ChatCall> = {}): ChatCall => ({
    token: 't',
    chain: ['pedido', 'guardado'],
    request: { messages: [{ role: 'user', content: 'hola' }] },
    stream: false,
    ...extra,
  });
  const reply = { content: 'Listo', toolCalls: [], finishReason: 'stop' as const, model: 'm' };
  const unavailable = Object.assign(new Error('sin runtime'), { name: 'SdkUnavailableError' });

  function direct() {
    const fake = fakeFetch((url) =>
      url.includes('copilot_internal')
        ? { body: { token: 'sesion-falsa' } }
        : { body: { choices: [{ message: { content: 'Directo' } }] } },
    );
    http.fetch = fake.fetch as unknown as typeof http.fetch;
    return fake.calls;
  }

  async function answer(chat: ChatCall, sdkChat: Parameters<typeof answerChat>[2]) {
    const { res, sent } = fakeVercelResponse();
    await answerChat(chat, res as unknown as VercelResponse, sdkChat);
    return sent;
  }

  it('responde con el formato de siempre y dice con qué esfuerzo', async () => {
    const calls = direct();
    const sent = await answer(call(), async () => ({ ...reply, effort: 'high' }));
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({
      model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Listo' }, finish_reason: 'stop' }],
      usage: { reasoning_effort: 'high' },
    });
    expect(calls.length).toBe(0);
  });

  it('en streaming envía las partes, el cierre y [DONE]', async () => {
    const sent = await answer(call({ stream: true }), async (_token, _request, options) => {
      options?.onThinking?.();
      options?.onDelta?.({ content: 'Lis' });
      return reply;
    });
    expect(sent.headers['Content-Type']).toContain('text/event-stream');
    expect(sent.written[0]).toBe(': razonando\n\n');
    expect(sent.written[1]).toContain('"content":"Lis"');
    expect(sent.written[2]).toContain('"finish_reason":"stop"');
    expect(sent.written[3]).toBe('data: [DONE]\n\n');
    expect(sent.ended).toBeTrue();
  });

  it('si el modelo pedido no está disponible, usa el de la conexión', async () => {
    const used: string[] = [];
    await answer(call(), async (_token, request) => {
      used.push(request.model);
      if (request.model === 'pedido') throw new ApiError(502, 'The requested model is not supported.');
      return reply;
    });
    expect(used).toEqual(['pedido', 'guardado']);
  });

  it('si el SDK no arranca, responde por la conexión directa', async () => {
    direct();
    const sent = await answer(call(), () => Promise.reject(unavailable));
    expect(sent.body).toEqual({ choices: [{ message: { content: 'Directo' } }] });
  });

  it('un error del modelo no se repite por la conexión directa (gastaría cupo dos veces)', async () => {
    const calls = direct();
    await expectAsync(answer(call(), () => Promise.reject(new ApiError(429, 'cupo')))).toBeRejectedWith(
      jasmine.objectContaining({ status: 429 }),
    );
    expect(calls.length).toBe(0);
  });

  it('un corte a mitad de la respuesta se avisa dentro del stream', async () => {
    const sent = await answer(call({ stream: true }), async (_token, _request, options) => {
      options?.onDelta?.({ content: 'Lis' });
      throw new ApiError(502, 'se cayó');
    });
    expect(sent.written[1]).toContain('"error":true,"status":502');
    expect(sent.ended).toBeTrue();
  });

  describe('«Automático»', () => {
    const catalog = (...models: object[]) => {
      const fake = fakeFetch((url) => {
        if (url.includes('copilot_internal')) return { body: { token: 'sesion-falsa' } };
        if (url.endsWith('/models')) return { body: { data: models } };
        return { body: { choices: [{ message: { content: 'Directo' } }] } };
      });
      http.fetch = fake.fetch as unknown as typeof http.fetch;
      return fake.calls;
    };

    it('los pasos siguientes repiten el modelo ya elegido; sin «Automático» no cambia nada', () => {
      expect(pinAutoChoice(buildModelChain(undefined, 'auto'), 'liviano')).toEqual(['liviano', 'auto']);
      expect(pinAutoChoice(['auto', 'potente'], undefined)).toEqual(['auto']);
      expect(pinAutoChoice(['auto'], 'auto')).toEqual(['auto']);
      expect(pinAutoChoice(['potente'], 'liviano')).toEqual(['potente']);
    });

    it('informa el modelo que respondió, en el primer paso y en los siguientes', async () => {
      const first = await answer(call({ chain: ['auto'] }), async () => ({ ...reply, model: 'liviano' }));
      expect(first.body).toEqual(jasmine.objectContaining({ usage: { auto_model: 'liviano' } }));
      const next = await answer(call({ chain: ['liviano', 'auto'] }), async () => ({ ...reply, model: 'liviano' }));
      expect(next.body).toEqual(jasmine.objectContaining({ usage: { auto_model: 'liviano' } }));
    });

    it('si el modelo del paso anterior ya no está, Copilot elige otro', async () => {
      const used: string[] = [];
      const sent = await answer(call({ chain: ['liviano', 'auto'] }), async (_token, request) => {
        used.push(request.model);
        if (request.model === 'liviano') throw new ApiError(502, 'The requested model is not supported.');
        return { ...reply, model: 'otro' };
      });
      expect(used).toEqual(['liviano', 'auto']);
      expect(sent.body).toEqual(jasmine.objectContaining({ usage: { auto_model: 'otro' } }));
    });

    it('por la conexión directa usa el modelo más liviano de la cuenta', async () => {
      const chat = { capabilities: { type: 'chat' }, model_picker_enabled: true };
      const calls = catalog(
        { ...chat, id: 'potente', model_picker_category: 'powerful' },
        { ...chat, id: 'liviano', model_picker_category: 'lightweight' },
      );
      const sent = await answer(call({ chain: ['auto'] }), () => Promise.reject(unavailable));
      expect(sent.body).toEqual({ choices: [{ message: { content: 'Directo' } }] });
      expect(JSON.stringify(calls.at(-1))).toContain('liviano');
      expect(JSON.stringify(calls.at(-1))).not.toContain('potente');
    });
  });

  it('GITHUB_COPILOT_ENGINE=direct apaga el SDK', async () => {
    direct();
    env()['GITHUB_COPILOT_ENGINE'] = 'direct';
    const sdkChat = jasmine.createSpy('sdkChat');
    const sent = await answer(call(), sdkChat);
    expect(sdkChat).not.toHaveBeenCalled();
    expect(sent.body).toEqual({ choices: [{ message: { content: 'Directo' } }] });
  });
});
