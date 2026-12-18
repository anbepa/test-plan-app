import {
  WriteRateLimiter,
  checkApproval,
  hashArgs,
  pendingAction,
  requiresApproval,
  stableStringify,
} from './approval';

describe('agent-kit / approval', () => {
  it('stableStringify ordena las llaves y omite undefined', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe('{"a":[2,{"d":1}],"b":1}');
    expect(stableStringify(undefined)).toBe('null');
  });

  it('hashArgs es estable ante el orden de llaves y cambia con los valores', () => {
    expect(hashArgs({ a: 1, b: 'x' })).toBe(hashArgs({ b: 'x', a: 1 }));
    expect(hashArgs({ a: 1 })).not.toBe(hashArgs({ a: 2 }));
    expect(hashArgs({ a: 1 })).toMatch(/^[0-9a-f]{16}$/);
  });

  it('solo las lecturas no piden aprobación', () => {
    expect(requiresApproval('read')).toBeFalse();
    expect(requiresApproval('write')).toBeTrue();
    expect(requiresApproval('danger')).toBeTrue();
  });

  const write = pendingAction({
    id: 'call_1',
    tool: 'create_test_plan',
    kind: 'write',
    args: { name: 'Plan X' },
    title: 'Crear plan',
  });
  const danger = pendingAction({
    id: 'call_2',
    tool: 'run_pipeline',
    kind: 'danger',
    args: { id: 42 },
    title: 'Lanzar pipeline',
  });

  it('una lectura se ejecuta sin decisión', () => {
    const read = pendingAction({ id: 'r', tool: 'get_plan', kind: 'read', args: { id: 1 }, title: 'Leer' });
    expect(checkApproval(read, undefined)).toEqual({ ok: true, args: { id: 1 } });
  });

  it('sin aprobación no se ejecuta', () => {
    const check = checkApproval(write, undefined);
    expect(check.ok).toBeFalse();
  });

  it('una decisión de otra llamada no sirve', () => {
    expect(checkApproval(write, { id: 'otra', approved: true, argsHash: write.argsHash }).ok).toBeFalse();
  });

  it('rechazada no se ejecuta y lo dice', () => {
    const check = checkApproval(write, { id: 'call_1', approved: false, argsHash: write.argsHash });
    expect(check).toEqual({ ok: false, reason: jasmine.stringMatching(/Rechazada por el usuario/) });
  });

  it('con argumentos cambiados se rechaza', () => {
    const check = checkApproval(write, { id: 'call_1', approved: true, argsHash: hashArgs({ name: 'Otro' }) });
    expect(check.ok).toBeFalse();
  });

  it('aprobada con el hash correcto se ejecuta', () => {
    expect(checkApproval(write, { id: 'call_1', approved: true, argsHash: write.argsHash })).toEqual({
      ok: true,
      args: { name: 'Plan X' },
    });
  });

  it('los argumentos editados se usan si su hash coincide', () => {
    const edited = { name: 'Plan corregido' };
    const ok = checkApproval(write, { id: 'call_1', approved: true, argsHash: hashArgs(edited), editedArgs: edited });
    expect(ok).toEqual({ ok: true, args: edited });
    const bad = checkApproval(write, { id: 'call_1', approved: true, argsHash: write.argsHash, editedArgs: edited });
    expect(bad.ok).toBeFalse();
  });

  it('una acción peligrosa necesita la segunda confirmación', () => {
    expect(checkApproval(danger, { id: 'call_2', approved: true, argsHash: danger.argsHash }).ok).toBeFalse();
    expect(
      checkApproval(danger, { id: 'call_2', approved: true, argsHash: danger.argsHash, confirmed: true }).ok,
    ).toBeTrue();
  });

  it('el límite de escrituras corta por conversación y ventana', () => {
    let now = 0;
    const limiter = new WriteRateLimiter(2, 1000, () => now);
    expect(limiter.tryAcquire('c1')).toBeTrue();
    expect(limiter.tryAcquire('c1')).toBeTrue();
    expect(limiter.tryAcquire('c1')).toBeFalse();
    expect(limiter.tryAcquire('c2')).toBeTrue();
    now = 1500;
    expect(limiter.tryAcquire('c1')).toBeTrue();
  });
});
