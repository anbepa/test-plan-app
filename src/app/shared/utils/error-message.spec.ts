import { errorMessage } from './error-message';

describe('errorMessage', () => {
  it('lee el mensaje de un Error', () => expect(errorMessage(new Error('boom'))).toBe('boom'));
  it('lee el mensaje de un objeto (error de Supabase)', () =>
    expect(errorMessage({ message: 'x', code: '1' })).toBe('x'));
  it('devuelve undefined si no hay mensaje', () => {
    expect(errorMessage('texto')).toBeUndefined();
    expect(errorMessage(null)).toBeUndefined();
    expect(errorMessage({})).toBeUndefined();
  });
});
