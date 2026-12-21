import { TestBed } from '@angular/core/testing';
import { SupabaseClientService } from '../database/supabase-client.service';
import { HuAgentPromptsPort } from '@core/data/ports/hu-agent-prompts.port';
import { SupabaseHuAgentPromptsAdapter } from '@core/data/supabase/supabase-user-data.adapters';
import { provideSupabaseAuth } from '@core/auth/supabase/supabase-auth.gateway';
import {
  DEFAULT_HU_AGENT_PROMPTS,
  HU_AGENT_PROMPT_LIMITS,
  HuAgentPromptsService,
  normalizeHuAgentPrompts,
} from './hu-agent-prompts.service';

function fakeDb(row: { prompts: unknown } | null, userId = 'u1') {
  const calls: any[] = [];
  const table = {
    select: () => table,
    eq: () => table,
    maybeSingle: async () => ({ data: row, error: null }),
    upsert: async (value: any, opts: any) => {
      calls.push(['upsert', value, opts]);
      return { error: null };
    },
    delete: () => ({
      eq: async (col: string, val: string) => {
        calls.push(['delete', col, val]);
        return { error: null };
      },
    }),
  };
  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: userId ? { user: { id: userId } } : null } }),
      getUser: async () => ({ data: { user: userId ? { id: userId } : null } }),
    },
    from: (name: string) => {
      calls.push(['from', name]);
      return table;
    },
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: SupabaseClientService, useValue: { supabase } },
      { provide: HuAgentPromptsPort, useClass: SupabaseHuAgentPromptsAdapter },
      ...provideSupabaseAuth(),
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
      expect(p.label.length).toBeLessThanOrEqual(HU_AGENT_PROMPT_LIMITS.maxLabel);
      expect(p.text.length).toBeLessThanOrEqual(HU_AGENT_PROMPT_LIMITS.maxText);
    });
  });

  it('normaliza: descarta vacíos, recorta, repite ids y limita la cantidad', () => {
    const list = normalizeHuAgentPrompts([
      { id: 'a', label: '  Mi   prompt ', text: ' Hola ', deep: 1 },
      { id: 'a', label: 'Otro', text: 'Texto' },
      { id: 'b', label: '', text: 'sin nombre' },
      null,
      'x',
      ...Array.from({ length: 20 }, (_, i) => ({ label: `P${i}`, text: 't' })),
    ]);
    expect(list[0]).toEqual({ id: 'a', label: 'Mi prompt', text: 'Hola', deep: true });
    expect(list[1].id).not.toBe('a');
    expect(list.length).toBe(HU_AGENT_PROMPT_LIMITS.maxPrompts);
    expect(normalizeHuAgentPrompts('nada' as any)).toEqual([]);
  });

  it('sin fila guardada usa los predeterminados; con fila usa la del usuario (y una lista vacía es vacía)', async () => {
    expect((await fakeDb(null).service.load()).length).toBe(4);
    const mine = await fakeDb({ prompts: [{ id: 'x', label: 'Mío', text: 'Pregunta', deep: false }] }).service.load();
    expect(mine).toEqual([{ id: 'x', label: 'Mío', text: 'Pregunta', deep: false }]);
    expect(await fakeDb({ prompts: [] }).service.load()).toEqual([]);
  });

  it('guarda por usuario, publica el cambio para el chat y restaura borrando la fila', async () => {
    const { service, calls } = fakeDb(null);
    const seen: number[] = [];
    service.prompts$.subscribe((list) => seen.push(list.length));
    await service.save([{ id: 'x', label: 'Mío', text: 'Pregunta', deep: true }]);
    const upsert = calls.find((c) => c[0] === 'upsert');
    expect(upsert[1]).toEqual({ user_id: 'u1', prompts: [{ id: 'x', label: 'Mío', text: 'Pregunta', deep: true }] });
    expect(upsert[2]).toEqual({ onConflict: 'user_id' });
    await service.reset();
    expect(calls.some((c) => c[0] === 'delete' && c[2] === 'u1')).toBeTrue();
    expect(seen).toEqual([4, 1, 4]);
  });
});
