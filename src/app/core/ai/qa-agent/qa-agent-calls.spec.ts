import type { ToolCall } from '../code-agent-runner';
import { domainsAfter, parallelReads, runCall } from './qa-agent-calls';
import type { QaAgentGraphState, QaAgentRunContext } from './qa-agent-state';
import { createQaToolRegistry } from './qa-agent-tools';

let seq = 0;
const call = (name: string, args: object = {}): ToolCall => ({
  id: `f${++seq}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

function scope(getWorkItem: jasmine.Spy = jasmine.createSpy('getWorkItem')) {
  const ctx = {
    registry: createQaToolRegistry(),
    toolCtx: { azure: { getWorkItem } },
    unmeteredMs: 0,
    failures: { count: 0, calls: new Map() },
    invalidWrites: new Map(),
  } as unknown as QaAgentRunContext;
  const state = { step: 1, domains: ['azure'], stats: { toolCalls: 0 } } as unknown as QaAgentGraphState;
  return { ctx, scope: { state, ctx, emit: () => undefined }, getWorkItem };
}

describe('Agente de QA · freno a las consultas que fallan', () => {
  it('no repite una consulta que falló por sus datos; con otros datos sí la hace', async () => {
    const spy = jasmine.createSpy('getWorkItem').and.rejectWith(new Error('El work item no existe.'));
    const { scope: s } = scope(spy);
    expect((await runCall(call('get_work_item', { id: 5 }), s)).result).toContain('No la repitas igual');
    expect((await runCall(call('get_work_item', { id: 5 }), s)).result).toContain('No se repitió get_work_item');
    expect(spy).toHaveBeenCalledTimes(1);
    await runCall(call('get_work_item', { id: 6 }), s);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('si Azure tardó, deja repetir una vez y a la tercera pide responder con lo verificado', async () => {
    const spy = jasmine.createSpy('getWorkItem').and.rejectWith(new Error('Azure DevOps no respondió a tiempo.'));
    const { scope: s } = scope(spy);
    const results: string[] = [];
    for (let i = 0; i < 3; i++) {
      s.state.step++;
      results.push((await runCall(call('get_work_item', { id: 5 }), s)).result);
    }
    expect(spy).toHaveBeenCalledTimes(2);
    expect(results[0]).toContain('una sola vez');
    expect(results[2]).toContain('no insistas por ese camino');
  });

  it('varias consultas a la vez que fallan cuentan como un solo intento', async () => {
    const { scope: s } = scope(jasmine.createSpy('getWorkItem').and.rejectWith(new Error('No existe.')));
    const results = await Promise.all([1, 2, 3, 4].map((id) => runCall(call('get_work_item', { id }), s)));
    expect(s.ctx.failures.count).toBe(1);
    expect(results.every((r) => !r.result.includes('no insistas'))).toBeTrue();
  });

  it('una escritura de un dominio apagado dice cuál activar, y no cuenta como fallo', async () => {
    const { scope: s } = scope();
    const { result } = await runCall(call('create_test_run'), s);
    expect(result).toContain('switch_domains con ["ejecucion"]');
    expect(s.ctx.failures.count).toBe(0);
  });
});

describe('Agente de QA · dominios que activa una consulta', () => {
  it('leer activa su dominio (hasta 3); escribir no', () => {
    const { ctx } = scope();
    const active = ['azure'];
    expect(domainsAfter([call('get_work_item')], ctx, active)).toBe(active);
    expect(domainsAfter([call('search_plans'), call('list_test_runs')], ctx, active)).toEqual([
      'azure',
      'plan',
      'ejecucion',
    ]);
    expect(domainsAfter([call('create_test_run')], ctx, active)).toBe(active);
    expect(domainsAfter([call('search_app')], ctx, active)).toBe(active);
    expect(domainsAfter([call('search_app')], { ...ctx, openCode: async () => null! }, active)).toEqual([
      'azure',
      'codigo',
    ]);
  });
});

describe('Agente de QA · consultas a la vez', () => {
  it('agrupa las lecturas seguidas y corta en una escritura o una herramienta que cambia el estado', () => {
    const { ctx } = scope();
    const calls = [
      call('get_work_item'),
      call('search_plans'),
      call('add_comment'),
      call('get_work_item'),
      call('switch_domains'),
    ];
    expect(parallelReads(calls, 0, ctx)).toBe(2);
    expect(parallelReads(calls, 2, ctx)).toBe(1);
    expect(parallelReads(calls, 3, ctx)).toBe(1);
  });
});
