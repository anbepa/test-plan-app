import { HttpErrorResponse } from '@angular/common/http';
import { describeError, errorMessage } from './error-message';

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

describe('describeError', () => {
  const http = (error: unknown) => new HttpErrorResponse({ status: 500, url: 'https://api.local', error });

  it('prefiere lo que explica el servidor', () => {
    expect(describeError(http({ message: 'PAT vencido' }), 'respaldo')).toBe('PAT vencido');
    expect(describeError(http({ error: 'Sin permiso' }), 'respaldo')).toBe('Sin permiso');
    expect(describeError(http({ message: 'tecnico', userMessage: 'Sin saldo' }), 'respaldo')).toBe('Sin saldo');
  });
  it('usa el mensaje del propio error o el texto recibido', () => {
    expect(describeError(new Error('boom'), 'respaldo')).toBe('boom');
    expect(describeError('directo', 'respaldo')).toBe('directo');
  });
  it('sin nada útil usa el respaldo, sin mostrar el texto técnico de la red', () => {
    for (const error of [http(null), null, undefined, '', {}])
      expect(describeError(error, 'respaldo')).toBe('respaldo');
  });
});
