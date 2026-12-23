import { TestBed } from '@angular/core/testing';
import { HuAgentService } from './hu-agent.service';
import { CodeExplorerAgentService } from './code-explorer-agent.service';
import { HuAgentMemoryGateway, type HuAgentMemoryUpsert } from '@domain/models/hu-agent-memory/gateway/hu-agent-memory.gateway';
import { SessionService } from '@core/auth/session.service';

/** Puerto de memoria en memoria: busca por clave y combina por user_id+hu_key. */
function fakeDb(initial: any[]) {
  const rows = initial.map((r) => ({ ...r }));
  const port: HuAgentMemoryGateway = {
    findByKeys: async (keys: string[]) => rows.filter((r) => keys.includes(r.hu_key)),
    upsert: async (row: HuAgentMemoryUpsert) => {
      const found = rows.find((r) => r.user_id === row.user_id && r.hu_key === row.hu_key);
      if (found) Object.assign(found, row);
      else rows.push({ ...row });
    },
  };
  return { rows, port };
}

describe('HuAgentService · memoria por HU y por plan', () => {
  const base = {
    user_id: 'u1',
    hu_key: '8104789',
    technical_context: '[RT-01] Router.java',
    notes: ['Hecho del código'],
    messages: [{ role: 'user', content: 'antiguo' }],
    code_source: { workItemId: 8104789 },
  };
  const planA = {
    user_id: 'u1',
    hu_key: '8104789#plan-a',
    messages: [{ role: 'user', content: 'Pregunta del plan A' }],
  };

  function service(db: any): HuAgentService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: HuAgentMemoryGateway, useValue: db.port },
        { provide: SessionService, useValue: { requireVerifiedUserId: async () => 'u1' } },
        { provide: CodeExplorerAgentService, useValue: {} },
      ],
    });
    const svc = TestBed.runInInjectionContext(() => new HuAgentService());
    (svc as any).userId = async () => 'u1';
    return svc;
  }

  it('comparte el contexto técnico y los hechos, pero la conversación es la del plan', async () => {
    const db = fakeDb([base, planA]);
    const svc = service(db);
    const a = await svc.load('8104789', '8104789#plan-a');
    expect(a.technicalContext).toContain('Router.java');
    expect(a.notes).toEqual(['Hecho del código']);
    expect(a.history.map((t) => t.content)).toEqual(['Pregunta del plan A']);

    const b = await svc.load('8104789', '8104789#plan-b');
    expect(b.technicalContext).toContain('Router.java');
    expect(b.history).toEqual([]);
  });

  it('guarda los hechos en la HU y la conversación en el plan, sin tocar el contexto del generador', async () => {
    const db = fakeDb([base]);
    const svc = service(db);
    await svc.saveConversation('8104789', [{ role: 'user', content: 'nueva' }], ['Hecho nuevo'], '8104789#plan-b');
    const hu = db.rows.find((r) => r.hu_key === '8104789');
    const plan = db.rows.find((r) => r.hu_key === '8104789#plan-b');
    expect(hu.notes).toEqual(['Hecho nuevo']);
    expect(hu.technical_context).toContain('Router.java');
    expect(hu.messages[0].content).toBe('antiguo');
    expect(plan.messages.map((t: any) => t.content)).toEqual(['nueva']);
    expect(plan.notes).toBeUndefined();
  });
});
