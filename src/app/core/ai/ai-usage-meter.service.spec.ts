import { AiUsageMeter, estimateTokens, formatUsageLine } from './ai-usage-meter.service';

describe('AiUsageMeter', () => {
  it('no registra nada fuera de una medición', () => {
    const meter = new AiUsageMeter();
    meter.recordResponse('x', 'm', { prompt_tokens: 5, completion_tokens: 1 }, { promptText: '', completionText: '' });
    meter.begin();
    expect(meter.end().calls.length).toBe(0);
  });

  it('suma el uso informado y estima cuando el proveedor no lo da', () => {
    const meter = new AiUsageMeter();
    meter.begin();
    meter.recordResponse(
      'judge',
      'gpt',
      { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } },
      { promptText: '', completionText: '' },
    );
    meter.recordResponse('cases', undefined, null, { promptText: 'a'.repeat(400), completionText: 'b'.repeat(80) });
    const { calls, totals } = meter.end();
    expect(totals).toEqual({
      calls: 2,
      promptTokens: 1100,
      completionTokens: 220,
      cachedTokens: 400,
      estimatedCalls: 1,
    });
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    expect(formatUsageLine(calls)).toContain('entrada 1100 (400 en caché)');
    expect(formatUsageLine(calls)).toContain('1 estimada(s)');
  });
});
