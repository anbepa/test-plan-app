import { partialJsonString, readChatStream } from './chat-stream';

async function* pieces(...parts: string[]): AsyncIterable<string> {
  for (const part of parts) yield part;
}

const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

describe('readChatStream (streaming del agente)', () => {
  it('arma el texto y lo va avisando, con el uso de tokens del último trozo', async () => {
    const seen: string[] = [];
    const result = await readChatStream(
      pieces(
        sse({ model: 'deepseek-flash', choices: [{ delta: { content: 'El CP2 ' } }] }),
        // un evento partido en dos trozos de red
        'data: {"choices":[{"delta":{"content":"valida el ',
        'rechazo."}}]}\n\n',
        sse({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 8, prompt_cache_hit_tokens: 64 } }),
        'data: [DONE]\n\n',
      ),
      (text) => seen.push(text),
    );
    expect(result.message.content).toBe('El CP2 valida el rechazo.');
    expect(seen[seen.length - 1]).toBe('El CP2 valida el rechazo.');
    expect(result.usage?.prompt_cache_hit_tokens).toBe(64);
    expect(result.model).toBe('deepseek-flash');
  });

  it('reconstruye tool_calls por partes y muestra la respuesta de answer mientras llega', async () => {
    const seen: string[] = [];
    const result = await readChatStream(
      pieces(
        sse({ choices: [{ delta: { reasoning_content: 'Pienso…' } }] }),
        sse({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'answer', arguments: '' } }],
              },
            },
          ],
        }),
        sse({
          choices: [
            { delta: { tool_calls: [{ index: 0, function: { arguments: '{"answer": "Sale de \\u0060tbl' } }] } },
          ],
        }),
        sse({
          choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '_receivable\\u0060.\\nL' } }] } }],
        }),
        sse({
          choices: [
            { delta: { tool_calls: [{ index: 0, function: { arguments: 'ínea 2", "sources": ["A.java:3"]}' } }] } },
          ],
        }),
        'data: [DONE]\n\n',
      ),
      (text) => seen.push(text),
    );
    const call = (result.message.tool_calls as any[])[0];
    expect(call.function.name).toBe('answer');
    expect(JSON.parse(call.function.arguments).sources).toEqual(['A.java:3']);
    expect(result.message.reasoning_content).toBe('Pienso…');
    expect(seen).toContain('Sale de `tbl');
    expect(seen[seen.length - 1]).toBe('Sale de `tbl_receivable`.\nLínea 2');
  });

  it('una herramienta que no es answer no se muestra como borrador', async () => {
    const seen: string[] = [];
    const result = await readChatStream(
      pieces(
        sse({ choices: [{ delta: { content: 'Reviso.' } }] }),
        sse({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: 'c1', function: { name: 'search_code', arguments: '{"terms":["x"]}' } }],
              },
            },
          ],
        }),
        'data: [DONE]\n\n',
      ),
      (text) => seen.push(text),
    );
    expect((result.message.tool_calls as any[])[0].function.name).toBe('search_code');
    expect(seen[seen.length - 1]).toBe('');
  });

  it('propaga el error que manda el proxy dentro del stream', async () => {
    await expectAsync(
      readChatStream(pieces(sse({ error: true, message: 'Stream interrumpido' }))),
    ).toBeRejectedWithError('Stream interrumpido');
  });

  it('el error del stream conserva su código; sin código es un corte (502)', async () => {
    for (const [sent, status] of [
      [{ status: 504 }, 504],
      [{}, 502],
    ] as const) {
      await expectAsync(readChatStream(pieces(sse({ error: true, message: 'x', ...sent })))).toBeRejectedWith(
        jasmine.objectContaining({ status }),
      );
    }
  });

  it('una respuesta vacía es un error (para caer a la llamada normal)', async () => {
    await expectAsync(readChatStream(pieces('data: [DONE]\n\n'))).toBeRejected();
  });

  it('partialJsonString decodifica un string JSON incompleto sin romperse en escapes cortados', () => {
    expect(partialJsonString('{"answer": "Hola\\nmun', 'answer')).toBe('Hola\nmun');
    expect(partialJsonString('{"answer": "con \\"comillas\\" y \\', 'answer')).toBe('con "comillas" y ');
    expect(partialJsonString('{"answer": "tilde \\u00e', 'answer')).toBe('tilde ');
    expect(partialJsonString('{"answer": "fin", "sources": []}', 'answer')).toBe('fin');
    expect(partialJsonString('{"sources": []', 'answer')).toBe('');
  });

  it('marca la respuesta cortada (máximo de tokens o stream sin terminar) y no la completa', async () => {
    const cut = await readChatStream(
      pieces(sse({ choices: [{ delta: { content: 'Hola' }, finish_reason: 'length' }] }), 'data: [DONE]\n\n'),
    );
    expect(cut.truncated).toBeTrue();
    const dropped = await readChatStream(pieces(sse({ choices: [{ delta: { content: 'Hola a me' } }] })));
    expect(dropped.truncated).toBeTrue();
    const ok = await readChatStream(
      pieces(sse({ choices: [{ delta: { content: 'Hola' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'),
    );
    expect(ok.truncated).toBeFalse();
  });
});
