import { httpErrorText } from './ai-quota';

describe('httpErrorText', () => {
  it('un corte del servidor se explica y dice qué hacer; los demás conservan el código', () => {
    for (const status of [502, 503, 504]) expect(httpErrorText(status)).toContain('tardó demasiado');
    expect(httpErrorText(500)).toContain('HTTP 500');
  });
});
