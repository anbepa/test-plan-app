import { cleanDomains, createQaToolRegistry, mentionedWorkItemId, routeByKeywords } from './qa-agent-tools';

describe('Agente de QA · route por palabras clave', () => {
  it('elige el dominio según el pedido', () => {
    expect(routeByKeywords('¿Qué planes tengo de la HU 8104789?')).toEqual(['plan']);
    expect(routeByKeywords('¿Qué valida el CP2 del plan Y?')).toEqual(['plan']);
    expect(routeByKeywords('Muéstrame el Test Plan 55 de Azure con sus suites')).toEqual(['azure', 'plan']);
    expect(routeByKeywords('busca los bugs activos del sprint 12')).toEqual(['azure']);
    expect(routeByKeywords('¿qué endpoint usa el código?')).toEqual(['codigo']);
  });

  it('sin pistas devuelve null (el nodo route pregunta al modelo)', () => {
    expect(routeByKeywords('hola, ¿qué puedes hacer?')).toBeNull();
  });

  it('limpia dominios desconocidos y repetidos', () => {
    expect(cleanDomains(['plan', 'plan', 'x', 'azure'])).toEqual(['plan', 'azure']);
  });

  it('detecta el id de la HU mencionado', () => {
    expect(mentionedWorkItemId('código de la HU 8104789')).toBe(8104789);
    expect(mentionedWorkItemId('el CP2')).toBeUndefined();
  });

  it('el registro tiene comunes + azure + plan; desde la Fase 3 solo azure escribe (con aprobación)', () => {
    const registry = createQaToolRegistry();
    expect(registry.domains().sort()).toEqual(['azure', 'plan']);
    expect(registry.forDomains(['plan']).every((tool) => tool.kind === 'read')).toBeTrue();
    const writes = registry.forDomains(['azure']).filter((tool) => tool.kind !== 'read');
    expect(writes.map((t) => t.name).sort()).toEqual([
      'add_link_to_work_item',
      'create_test_plan',
      'create_test_suite',
      'update_work_item_fields',
      'upload_risk_matrix',
    ]);
    const names = registry.modelTools(['plan']).map((t) => t.function.name);
    expect(names).toEqual(['plan', 'answer', 'switch_domains', 'remember', 'search_plans', 'get_plan']);
  });
});
