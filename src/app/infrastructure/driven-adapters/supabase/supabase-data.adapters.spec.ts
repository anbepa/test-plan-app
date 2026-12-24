import { TestBed } from '@angular/core/testing';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { DataError } from '@domain/models/common/data-error';
import { SupabaseTestPlanAdapter } from './supabase-test-plan.adapter';
import { SupabaseUserStoryAdapter } from './supabase-user-story.adapter';
import { SupabaseExecutionRecordsAdapter } from './supabase-execution.adapters';
import { SupabaseAgentPromptsAdapter } from './supabase-user-data.adapters';

type Call = [string, ...unknown[]];

/** Cliente Supabase falso: registra la cadena de llamadas y resuelve con `result`. */
function fakeSupabase(result: { data: unknown; error: unknown; count?: number }) {
  const calls: Call[] = [];
  const builder: any = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve(result);
        return (...args: unknown[]) => {
          calls.push([prop, ...args]);
          return builder;
        };
      },
    },
  );
  const supabase = {
    from: (table: string) => {
      calls.push(['from', table]);
      return builder;
    },
  };
  return { supabase, calls };
}

function setup(result: { data: unknown; error: unknown }) {
  const fake = fakeSupabase(result);
  TestBed.configureTestingModule({
    providers: [{ provide: SupabaseClientService, useValue: { supabase: fake.supabase } }],
  });
  return fake;
}

describe('Adaptadores Supabase de datos', () => {
  it('TestPlan traduce el error del proveedor a DataError conservando code y details', async () => {
    setup({ data: null, error: { code: '42501', message: 'denegado', details: 'rls' } });
    const err = await TestBed.inject(SupabaseTestPlanAdapter)
      .getCellName('p1')
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err instanceof DataError).toBeTrue();
    expect((err as DataError).code).toBe('42501');
    expect((err as DataError).details).toBe('rls');
    expect((err as DataError).message).toBe('denegado');
  });

  it('UserStory.customIds usa user_stories filtrado por ids y cae al id si no hay custom_id', async () => {
    const fake = setup({
      data: [
        { id: 'a', custom_id: 'HU-1' },
        { id: 'b', custom_id: null },
      ],
      error: null,
    });
    const ids = await TestBed.inject(SupabaseUserStoryAdapter).customIds(['a', 'b']);
    expect(ids).toEqual({ a: 'HU-1', b: 'b' });
    expect(fake.calls).toContain(['from', 'user_stories']);
    expect(fake.calls).toContain(['in', 'id', ['a', 'b']]);
  });

  it('AgentPrompts guarda con upsert por user_id y restaura borrando la fila del usuario', async () => {
    const fake = setup({ data: null, error: null });
    const adapter = TestBed.inject(SupabaseAgentPromptsAdapter);
    expect(await adapter.get('u1', 'qa')).toBeNull();
    await adapter.save('u1', 'qa', [{ id: 'x' }]);
    await adapter.remove('u1', 'qa');
    expect(fake.calls).toContain(['from', 'hu_agent_prompts']);
    expect(fake.calls).toContain([
      'upsert',
      { user_id: 'u1', prompts: [{ agent: 'qa', prompts: [{ id: 'x' }] }] },
      { onConflict: 'user_id' },
    ]);
    expect(fake.calls).toContain(['delete']);
    expect(fake.calls).toContain(['eq', 'user_id', 'u1']);
  });

  it('AgentPrompts: la lista plana de antes es la de la HU y guardar la de QA no la pierde', async () => {
    const fake = setup({ data: { prompts: [{ id: 'viejo' }] }, error: null });
    const adapter = TestBed.inject(SupabaseAgentPromptsAdapter);
    expect(await adapter.get('u1', 'hu')).toEqual({ prompts: [{ id: 'viejo' }] });
    expect(await adapter.get('u1', 'qa')).toBeNull();
    await adapter.save('u1', 'qa', []);
    expect(fake.calls).toContain([
      'upsert',
      {
        user_id: 'u1',
        prompts: [
          { agent: 'hu', prompts: [{ id: 'viejo' }] },
          { agent: 'qa', prompts: [] },
        ],
      },
      { onConflict: 'user_id' },
    ]);
  });

  it('AgentPrompts: restaurar los de un agente conserva los del otro', async () => {
    const hu = { agent: 'hu', prompts: [{ id: 'h' }] };
    const fake = setup({ data: { prompts: [hu, { agent: 'qa', prompts: [] }] }, error: null });
    const adapter = TestBed.inject(SupabaseAgentPromptsAdapter);
    expect(await adapter.get('u1', 'qa')).toEqual({ prompts: [] });
    await adapter.remove('u1', 'qa');
    expect(fake.calls).toContain(['upsert', { user_id: 'u1', prompts: [hu] }, { onConflict: 'user_id' }]);
    expect(fake.calls).not.toContain(['delete']);
  });

  it('ExecutionRecords devuelve { data, error } sin lanzar y conserva el name del error de red', async () => {
    const fake = setup({ data: null, error: { name: 'TypeError', message: 'Failed to fetch' } });
    const res = await TestBed.inject(SupabaseExecutionRecordsAdapter).listByUser('u1', 'hu1');
    expect(res.data).toBeNull();
    expect(res.error?.name).toBe('TypeError');
    expect(fake.calls).toContain(['from', 'plan_executions']);
    expect(fake.calls).toContain(['eq', 'hu_id', 'hu1']);
  });

  it('ExecutionRecords.listSummaries pide solo los estados, sin descargar execution_data completo', async () => {
    const fake = setup({
      data: [
        {
          id: 'e1',
          hu_id: 'hu1',
          hu_title: 'Saldo',
          created_at: '2026-01-01T00:00:00Z',
          updated_ms: 7,
          s0: 'completed',
          s1: 'failed',
          s2: null,
        },
      ],
      error: null,
    });
    const { data } = await TestBed.inject(SupabaseExecutionRecordsAdapter).listSummaries('u1', 'hu1');
    expect(data).toEqual([
      {
        id: 'e1',
        huId: 'hu1',
        huTitle: 'Saldo',
        createdAt: Date.parse('2026-01-01T00:00:00Z'),
        updatedAt: 7,
        statuses: ['completed', 'failed'],
      },
    ]);
    const columns = fake.calls.filter(([name]) => name === 'select').map(([, cols]) => String(cols));
    expect(columns.length).toBe(1);
    expect(columns[0].split(', ')).not.toContain('execution_data');
    expect(fake.calls).toContain(['eq', 'user_id', 'u1']);
    expect(fake.calls).toContain(['eq', 'hu_id', 'hu1']);
  });

  it('ExecutionRecords.listSummaries lee completas las ejecuciones que no caben en la consulta liviana', async () => {
    const cases = Array.from({ length: 55 }, () => ({ status: 'pending' }));
    const fake = setup({ data: [{ id: 'grande', s0: 'pending', s40: 'pending', cases }], error: null });
    const { data } = await TestBed.inject(SupabaseExecutionRecordsAdapter).listSummaries('u1');
    expect(data?.[0].statuses.length).toBe(55);
    expect(fake.calls).toContain(['in', 'id', ['grande']]);
  });
});
