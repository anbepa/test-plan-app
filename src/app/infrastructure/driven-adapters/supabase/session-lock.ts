/** Espera máxima del turno: más que eso es una pestaña colgada (en el celular quedan congeladas en segundo plano). */
const MAX_WAIT_MS = 5000;

/** Supabase reconoce este error por `isAcquireTimeout` y lo deja pasar: otra pestaña ya está renovando la sesión. */
class SessionLockBusyError extends Error {
  readonly isAcquireTimeout = true;
}

/**
 * Turno entre pestañas para leer y renovar la sesión. El de Supabase espera sin límite: si otra pestaña
 * se colgaba con el turno, la app se quedaba en "Cargando sesión..." para siempre. Aquí, pasado el tiempo
 * máximo, se le quita el turno y se sigue.
 */
export async function sessionLock<T>(
  name: string,
  acquireTimeout: number,
  run: () => Promise<T>,
  maxWait = MAX_WAIT_MS,
): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return run();

  if (acquireTimeout === 0) {
    const done = await locks.request(name, { ifAvailable: true }, async (lock) =>
      lock ? { value: await run() } : null,
    );
    if (!done) throw new SessionLockBusyError('Otra pestaña está usando la sesión.');
    return done.value;
  }

  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), acquireTimeout > 0 ? acquireTimeout : maxWait);
  let running: Promise<T> | undefined;
  const start = (): Promise<T> => {
    clearTimeout(timer);
    return (running = run());
  };
  try {
    return await locks.request(name, { signal: waiting.signal }, start);
  } catch (error) {
    // Otra pestaña quitó el turno a mitad de camino: la operación sigue y vale su resultado.
    if (running) return running;
    if (!waiting.signal.aborted) throw error;
    return locks.request(name, { steal: true }, run);
  } finally {
    clearTimeout(timer);
  }
}
