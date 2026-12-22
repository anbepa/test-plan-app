import { describeAiError, knownAiError } from '../../../../api/_ai-errors';

describe('errores del proxy de DeepSeek', () => {
  it('sin saldo: lo explica y responde 402 para que la app no reintente', () => {
    const body = JSON.stringify({ error: { message: 'Insufficient Balance', code: 'invalid_request_error' } });
    for (const error of [new Error(body), Object.assign(new Error('{}'), { status: 402 })]) {
      const described = describeAiError(error);
      expect(described.status).toBe(402);
      expect(described.userMessage).toContain('no tiene saldo');
    }
  });

  it('reconoce límite de uso y clave inválida', () => {
    expect(knownAiError(429, '')?.userMessage).toContain('ocupado');
    expect(knownAiError(401, '')?.userMessage).toContain('API Key');
  });

  it('lo desconocido usa el mensaje genérico y conserva el detalle', () => {
    expect(knownAiError(400, 'raro')).toBeNull();
    const described = describeAiError(new Error('raro'));
    expect([described.status, described.technicalDetails]).toEqual([500, 'raro']);
  });
});
