import { TestBed } from '@angular/core/testing';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { TestRunGateway } from '@domain/models/test-run/gateway/test-run.gateway';
import { SupabaseTestRunAdapter } from './supabase-test-run.adapter';

/** Constructor de consultas falso que registra los filtros aplicados. */
function fakeSupabase(result: { data?: unknown; error?: unknown } = {}) {
  const calls: { op: string; args: unknown[] }[] = [];
  const builder: any = {};
  for (const op of ['select', 'insert', 'update', 'delete', 'eq', 'order', 'single']) {
    builder[op] = (...args: unknown[]) => {
      calls.push({ op, args });
      return builder;
    };
  }
  builder.then = (resolve: (v: unknown) => void) => resolve({ data: result.data ?? null, error: result.error ?? null });
  return { calls, supabase: { from: (table: string) => (calls.push({ op: 'from', args: [table] }), builder) } };
}

describe('SupabaseTestRunAdapter', () => {
  function setup(result?: { data?: unknown; error?: unknown }) {
    const fake = fakeSupabase(result);
    TestBed.configureTestingModule({
      providers: [
        { provide: SupabaseClientService, useValue: fake },
        { provide: TestRunGateway, useClass: SupabaseTestRunAdapter },
      ],
    });
    return { repo: TestBed.inject(TestRunGateway), calls: fake.calls };
  }

  it('filtra por execution_id cuando el id es exec_…', async () => {
    const { repo, calls } = setup();
    await repo.updateProgress('exec_1', 'u1', { status: 'Completed', completed: 2, total: 2 });
    expect(calls).toContain(jasmine.objectContaining({ op: 'eq', args: ['execution_id', 'exec_1'] }));
    expect(calls).toContain(jasmine.objectContaining({ op: 'eq', args: ['user_id', 'u1'] }));
  });

  it('filtra por id cuando es un test run', async () => {
    const { repo, calls } = setup();
    await repo.updateProgress('tr-abc', 'u1', { status: 'Pending', completed: 0, total: 3 });
    expect(calls).toContain(jasmine.objectContaining({ op: 'eq', args: ['id', 'tr-abc'] }));
  });

  it('listByUser filtra por HU solo si se indica', async () => {
    const { repo, calls } = setup({ data: [{ id: 'tr-1' }] });
    const rows = await repo.listByUser('u1');
    expect(rows.length).toBe(1);
    expect(calls.some((c) => c.op === 'eq' && c.args[0] === 'hu_id')).toBeFalse();
  });

  it('lanza el error de la base de datos', async () => {
    const { repo } = setup({ error: { message: 'boom' } });
    await expectAsync(repo.delete('tr-1', 'u1')).toBeRejected();
  });
});
