import { z } from 'zod';
import {
  COMMON_DOMAIN,
  ToolRegistry,
  defineTool,
  executeTool,
  parseToolArgs,
  toModelTool,
  toolErrorText,
} from './tool-definition';

describe('agent-kit / tool-definition', () => {
  const getPlan = defineTool({
    name: 'get_plan',
    description: 'Trae un plan por id',
    kind: 'read',
    domain: 'plan',
    schema: z.object({ id: z.number().int().positive().describe('Id del plan'), full: z.boolean().optional() }),
    run: async (args) => ({ ok: true, data: { id: args.id } }),
  });
  const createPlan = defineTool({
    name: 'create_plan',
    description: 'Crea un plan',
    kind: 'write',
    domain: 'plan',
    schema: z.object({ name: z.string().min(1) }),
    run: async () => {
      throw new Error('Azure respondió 500');
    },
  });
  const answer = defineTool({
    name: 'answer',
    description: 'Respuesta final',
    kind: 'read',
    domain: COMMON_DOMAIN,
    schema: z.object({ answer: z.string() }),
    run: async (args) => ({ ok: true, data: args.answer }),
  });
  const pipelines = defineTool({
    name: 'list_pipelines',
    description: 'Lista pipelines',
    kind: 'read',
    domain: 'pipelines',
    schema: z.object({}),
    run: async () => ({ ok: true, data: [] }),
  });

  it('genera el JSON Schema del modelo desde zod (sin $schema)', () => {
    const tool = toModelTool(getPlan);
    expect(tool.type).toBe('function');
    expect(tool.function.name).toBe('get_plan');
    expect(tool.function.parameters['$schema']).toBeUndefined();
    expect(tool.function.parameters['type']).toBe('object');
    expect(tool.function.parameters['required']).toEqual(['id']);
    const props = tool.function.parameters['properties'] as Record<string, { description?: string }>;
    expect(props['id'].description).toBe('Id del plan');
  });

  it('valida los argumentos y explica qué falló', () => {
    expect(parseToolArgs(getPlan, { id: 3 })).toEqual({ ok: true, args: { id: 3 } });
    const bad = parseToolArgs(getPlan, { id: 'x' });
    expect(bad.ok).toBeFalse();
    if (!bad.ok) expect(bad.error).toContain('get_plan');
    if (!bad.ok) expect(bad.error).toContain('id');
  });

  it('executeTool no ejecuta con argumentos inválidos', async () => {
    const run = spyOn(getPlan, 'run').and.callThrough();
    const result = await executeTool(getPlan, { id: -1 }, {});
    expect(result.ok).toBeFalse();
    expect(run).not.toHaveBeenCalled();
  });

  it('acepta listas y objetos que el modelo mandó como texto JSON, sin tocar los textos normales', () => {
    const def = { name: 'x', schema: z.object({ fields: z.array(z.string()).optional(), text: z.string() }) };
    expect(parseToolArgs(def, { fields: '["name"]', text: '[borrador] hola' })).toEqual({
      ok: true,
      args: { fields: ['name'], text: '[borrador] hola' },
    });
    expect(parseToolArgs(def, { fields: '[1, 2', text: 'a' }).ok).toBeFalse();
    // Un texto que es JSON válido se queda como texto cuando el esquema pide texto.
    expect(parseToolArgs(def, { text: '["a"]' })).toEqual({ ok: true, args: { text: '["a"]' } });
  });

  it('executeTool convierte las excepciones en { ok: false }', async () => {
    expect(await executeTool(createPlan, { name: 'Plan' }, {})).toEqual({ ok: false, error: 'Azure respondió 500' });
    expect(await executeTool(getPlan, { id: 7 }, {})).toEqual({ ok: true, data: { id: 7 } });
  });

  it('toolErrorText entiende varios formatos de error', () => {
    expect(toolErrorText(new Error('a'))).toBe('a');
    expect(toolErrorText({ error: { message: 'b' } })).toBe('b');
    expect(toolErrorText('c')).toBe('c');
    expect(toolErrorText(null)).toBe('error');
  });

  it('el registro filtra por dominio y siempre incluye las comunes', () => {
    const registry = new ToolRegistry().register(answer, getPlan, createPlan, pipelines);
    expect(registry.domains()).toEqual(['plan', 'pipelines']);
    expect(registry.forDomains(['plan']).map((t) => t.name)).toEqual(['answer', 'get_plan', 'create_plan']);
    expect(registry.forDomains([]).map((t) => t.name)).toEqual(['answer']);
    expect(registry.modelTools(['pipelines']).map((t) => t.function.name)).toEqual(['answer', 'list_pipelines']);
    expect(registry.get('get_plan')).toBe(getPlan);
    expect(registry.get('nada')).toBeUndefined();
  });

  it('el registro rechaza nombres duplicados', () => {
    const registry = new ToolRegistry().register(getPlan);
    expect(() => registry.register(getPlan)).toThrowError(/duplicada/);
  });
});
