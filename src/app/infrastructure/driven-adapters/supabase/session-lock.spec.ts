import { sessionLock } from './session-lock';

describe('sessionLock', () => {
  let name: string;
  /** Otra pestaña que toma el turno y no lo suelta. */
  const hang = (): Promise<void> =>
    new Promise((taken) => {
      navigator.locks
        .request(name, () => {
          taken();
          return new Promise<void>(() => undefined);
        })
        .catch(() => undefined);
    });

  beforeEach(() => (name = `turno-${Math.random()}`));

  it('una operación espera a que termine la anterior', async () => {
    const order: string[] = [];
    const operation = (label: string) => async (): Promise<string> => {
      order.push(`empieza ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push(`termina ${label}`);
      return label;
    };
    expect(await Promise.all([sessionLock(name, -1, operation('a')), sessionLock(name, -1, operation('b'))])).toEqual([
      'a',
      'b',
    ]);
    expect(order).toEqual(['empieza a', 'termina a', 'empieza b', 'termina b']);
  });

  it('si otra pestaña quedó colgada con el turno, sigue después de la espera máxima', async () => {
    await hang();
    expect(await sessionLock(name, -1, async () => 'sesión', 30)).toBe('sesión');
    expect(await sessionLock(name, -1, async () => 'otra vez', 30)).toBe('otra vez');
  });

  it('al perder el turno a mitad de camino conserva su resultado, y sus errores llegan tal cual', async () => {
    const slow = sessionLock(name, -1, () => new Promise((resolve) => setTimeout(() => resolve('lenta'), 80)));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await sessionLock(name, -1, async () => 'rápida', 20)).toBe('rápida');
    expect(await slow).toBe('lenta');
    await expectAsync(sessionLock(name, -1, () => Promise.reject(new Error('sin red')))).toBeRejectedWithError(
      'sin red',
    );
  });

  it('sin espera, avisa que el turno está ocupado para que Supabase lo intente después', async () => {
    expect(await sessionLock(name, 0, async () => 1)).toBe(1);
    await hang();
    await expectAsync(sessionLock(name, 0, async () => 1)).toBeRejectedWith(
      jasmine.objectContaining({ isAcquireTimeout: true }),
    );
  });
});
