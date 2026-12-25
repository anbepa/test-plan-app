import { TestBed } from '@angular/core/testing';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
import { SessionService } from '@core/auth/session.service';
import {
  QaAgentConversationGateway,
  cleanTitle,
} from '@domain/models/qa-agent-conversation/gateway/qa-agent-conversation.gateway';
import { SupabaseQaAgentConversationAdapter, toConversation } from './supabase-qa-agent-conversation.adapter';

/** Constructor de consultas falso que registra lo aplicado. */
function fakeSupabase(result: { data?: unknown; error?: unknown } = {}) {
  const calls: { op: string; args: unknown[] }[] = [];
  const builder: Record<string, unknown> = {};
  for (const op of ['select', 'insert', 'update', 'delete', 'eq', 'order', 'limit', 'single', 'maybeSingle']) {
    builder[op] = (...args: unknown[]) => {
      calls.push({ op, args });
      return builder;
    };
  }
  builder['then'] = (resolve: (v: unknown) => void) =>
    resolve({ data: result.data ?? null, error: result.error ?? null });
  return { calls, supabase: { from: (table: string) => (calls.push({ op: 'from', args: [table] }), builder) } };
}

describe('SupabaseQaAgentConversationAdapter', () => {
  function setup(result?: { data?: unknown; error?: unknown }) {
    const fake = fakeSupabase(result);
    TestBed.configureTestingModule({
      providers: [
        { provide: SupabaseClientService, useValue: fake },
        {
          provide: SessionService,
          useValue: { requireUserId: async () => 'u1', requireVerifiedUserId: async () => 'u1' },
        },
        { provide: QaAgentConversationGateway, useClass: SupabaseQaAgentConversationAdapter },
      ],
    });
    return { repo: TestBed.inject(QaAgentConversationGateway), calls: fake.calls };
  }

  it('list filtra por usuario y ordena por la más reciente', async () => {
    const { repo, calls } = setup({ data: [{ id: 'c1', title: null, updated_at: '2026-12-18' }] });
    expect(await repo.list()).toEqual([{ id: 'c1', title: 'Conversación', updatedAt: '2026-12-18' }]);
    expect(calls).toContain(jasmine.objectContaining({ op: 'from', args: ['qa_agent_conversations'] }));
    expect(calls).toContain(jasmine.objectContaining({ op: 'eq', args: ['user_id', 'u1'] }));
    expect(calls).toContain(jasmine.objectContaining({ op: 'order', args: ['updated_at', { ascending: false }] }));
  });

  it('create guarda usuario, título recortado y contexto vacío', async () => {
    const { repo, calls } = setup({ data: { id: 'c2', title: 'Hola', messages: [], context: {}, updated_at: 'x' } });
    const conversation = await repo.create('  Hola  ');
    expect(conversation.context).toEqual({ facts: [], domains: [] });
    const insert = calls.find((c) => c.op === 'insert');
    expect(insert?.args[0]).toEqual(jasmine.objectContaining({ user_id: 'u1', title: 'Hola' }));
  });

  it('save solo guarda los últimos turnos', async () => {
    const { repo, calls } = setup();
    const messages = Array.from({ length: 70 }, (_, i) => ({ role: 'user' as const, content: `${i}`, at: '' }));
    await repo.save({ id: 'c1', title: 't', updatedAt: '', messages, context: { facts: [], domains: [] } });
    const update = calls.find((c) => c.op === 'update')?.args[0] as { messages: unknown[] };
    expect(update.messages.length).toBe(60);
    expect(calls).toContain(jasmine.objectContaining({ op: 'eq', args: ['id', 'c1'] }));
  });

  it('lanza el error de la base de datos', async () => {
    const { repo } = setup({ error: { message: 'boom' } });
    await expectAsync(repo.remove('c1')).toBeRejectedWithError('boom');
  });

  it('toConversation tolera columnas vacías o con otro formato', () => {
    const c = toConversation({
      id: 'c',
      title: 'T',
      updated_at: 'u',
      messages: 'x',
      context: { workItemId: 5, facts: ['a'] },
    });
    expect(c.messages).toEqual([]);
    expect(c.context).toEqual({ facts: ['a'], domains: [], workItemId: 5 });
    expect(cleanTitle('a'.repeat(100)).length).toBe(80);
  });
});
