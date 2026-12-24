import { TestBed } from '@angular/core/testing';
import { AgentPromptsGateway } from '@domain/models/agent-prompts/gateway/agent-prompts.gateway';
import { SessionService } from '@core/auth/session.service';
import { AGENT_PROMPT_LIMITS, normalizeAgentPrompts } from './agent-prompts.service';
import { DEFAULT_HU_AGENT_PROMPTS, HuAgentPromptsService } from './hu-agent-prompts.service';

function fakeDb(row: { prompts: unknown } | null, userId = 'u1') {
  const calls: any[] = [];
  const port: AgentPromptsGateway = {
    get: async () => row,
    save: async (uid, agent, prompts) => {
      calls.push(['save', uid, agent, prompts]);
    },
    remove: async (uid, agent) => {
      calls.push(['remove', uid, agent]);
    },
  };
  const session = {
    sessionUserId: async () => userId,
    requireVerifiedUserId: async () => userId,
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: AgentPromptsGateway, useValue: port },
      { provide: SessionService, useValue: session },
    ],
  });
  return { service: TestBed.runInInjectionContext(() => new HuAgentPromptsService()), calls };
}

describe('HuAgentPromptsService', () => {
  it('trae 4 prompts predeterminados, el primero el flujo E2E con datos desde cero', () => {
    expect(DEFAULT_HU_AGENT_PROMPTS.length).toBe(4);
    expect(DEFAULT_HU_AGENT_PROMPTS[0].label).toContain('E2E');
    expect(DEFAULT_HU_AGENT_PROMPTS[0].text).toContain('Receta de datos desde cero');
    expect(DEFAULT_HU_AGENT_PROMPTS[0].text).toContain('sin tablas');
    expect(DEFAULT_HU_AGENT_PROMPTS[1].text).toContain('si falla va a un nodo rojo');
    expect(new Set(DEFAULT_HU_AGENT_PROMPTS.map((p) => p.id)).size).toBe(4);
    DEFAULT_HU_AGENT_PROMPTS.forEach((p) => {
      expect(p.label.length).toBeLessThanOrEqual(AGENT_PROMPT_LIMITS.maxLabel);
      expect(p.text.length).toBeLessThanOrEqual(AGENT_PROMPT_LIMITS.maxText);
    });
  });

  it('normaliza: descarta vacíos, recorta, repite ids y limita la cantidad', () => {
    const list = normalizeAgentPrompts([
      { id: 'a', label: '  Mi   prompt ', text: ' Hola ', deep: 1 },
      { id: 'a', label: 'Otro', text: 'Texto' },
      { id: 'b', label: '', text: 'sin nombre' },
      null,
      'x',
      ...Array.from({ length: 20 }, (_, i) => ({ label: `P${i}`, text: 't' })),
    ]);
    expect(list[0]).toEqual({ id: 'a', label: 'Mi prompt', text: 'Hola' });
    expect(list[1].id).not.toBe('a');
    expect(list.length).toBe(AGENT_PROMPT_LIMITS.maxPrompts);
    expect(normalizeAgentPrompts('nada' as any)).toEqual([]);
  });

  it('sin fila guardada usa los predeterminados; con fila usa la del usuario (y una lista vacía es vacía)', async () => {
    expect((await fakeDb(null).service.load()).length).toBe(4);
    const mine = await fakeDb({ prompts: [{ id: 'x', label: 'Mío', text: 'Pregunta', deep: false }] }).service.load();
    expect(mine).toEqual([{ id: 'x', label: 'Mío', text: 'Pregunta' }]);
    expect(await fakeDb({ prompts: [] }).service.load()).toEqual([]);
  });

  it('guarda por usuario, publica el cambio para el chat y restaura borrando la fila', async () => {
    const { service, calls } = fakeDb(null);
    const seen: number[] = [];
    service.prompts$.subscribe((list) => seen.push(list.length));
    await service.save([{ id: 'x', label: 'Mío', text: 'Pregunta' }]);
    const saved = calls.find((c) => c[0] === 'save');
    expect(saved[1]).toBe('u1');
    expect(saved[2]).toBe('hu');
    expect(saved[3]).toEqual([{ id: 'x', label: 'Mío', text: 'Pregunta' }]);
    await service.reset();
    expect(calls).toContain(['remove', 'u1', 'hu']);
    expect(seen).toEqual([4, 1, 4]);
  });
});
