import { fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { AiProvidersService } from './ai-providers.service';

describe('AiProvidersService', () => {
  beforeEach(() => localStorage.removeItem('active_ai_provider'));
  afterEach(() => localStorage.removeItem('active_ai_provider'));

  /** Indica si `ready()` ya terminó. */
  function wait(service: AiProvidersService): () => boolean {
    let done = false;
    void service.ready().then(() => (done = true));
    return () => done;
  }

  it('sin consulta en curso no hace esperar', fakeAsync(() => {
    const isReady = wait(new AiProvidersService());
    flushMicrotasks();
    expect(isReady()).toBeTrue();
  }));

  it('espera el proveedor guardado en la cuenta antes de llamar a la IA', fakeAsync(() => {
    const service = new AiProvidersService();
    service.syncWith(
      new Promise<void>((resolve) => setTimeout(resolve, 2000)).then(() => service.setActiveProvider('github-models')),
    );
    const isReady = wait(service);
    tick(1999);
    expect(isReady()).toBeFalse();
    tick(1);
    expect(isReady()).toBeTrue();
    expect(service.getActiveProviderId()).toBe('github-models');
  }));

  it('si la consulta falla o no responde, sigue con el proveedor que haya', fakeAsync(() => {
    const service = new AiProvidersService();
    service.syncWith(Promise.reject(new Error('sin red')));
    const failed = wait(service);
    flushMicrotasks();
    expect(failed()).toBeTrue();
    service.syncWith(new Promise(() => undefined));
    const silent = wait(service);
    tick(8000);
    expect(silent()).toBeTrue();
    expect(service.getActiveProviderId()).toBe('deepseek');
  }));
});
