import { cleanDomains, createQaToolRegistry, mentionedWorkItemId, routeByKeywords } from './qa-agent-tools';

describe('Agente de QA · route por palabras clave', () => {
  it('elige el dominio según el pedido', () => {
    expect(routeByKeywords('¿Qué planes tengo de la HU 8104789?')).toEqual(['plan']);
    expect(routeByKeywords('¿Qué valida el CP2 del plan Y?')).toEqual(['plan']);
    expect(routeByKeywords('Muéstrame el Test Plan 55 de Azure con sus suites')).toEqual(['azure', 'plan']);
    expect(routeByKeywords('busca los bugs activos del sprint 12')).toEqual(['azure']);
    expect(routeByKeywords('¿qué endpoint usa el código?')).toEqual(['codigo']);
    expect(routeByKeywords('Crea el plan de pruebas de la HU 8104789')).toEqual(['plan']);
    expect(routeByKeywords('revisa por qué falló https://dev.azure.com/org/P/_build/results?buildId=9')?.[0]).toBe(
      'pipelines',
    );
    expect(routeByKeywords('¿qué falla en el pipeline 42?')).toEqual(['pipelines']);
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

  it('el registro tiene comunes + azure + pipelines + plan + ejecucion + automatizacion; las escrituras piden aprobación', () => {
    const registry = createQaToolRegistry();
    expect(registry.domains().sort()).toEqual(['automatizacion', 'azure', 'ejecucion', 'pipelines', 'plan']);
    const pipelineWrites = registry.forDomains(['pipelines']).filter((tool) => tool.kind !== 'read');
    expect(pipelineWrites.map((t) => `${t.name}:${t.kind}`).sort()).toEqual([
      'commit_changes:danger',
      'create_branch:danger',
      'create_pull_request:danger',
    ]);
    const planWrites = registry.forDomains(['plan']).filter((tool) => tool.kind !== 'read');
    expect(planWrites.map((t) => `${t.name}:${t.kind}`).sort()).toEqual([
      'edit_plan_scenarios:write',
      'remove_user_story_from_plan:danger',
      'save_test_plan:write',
      'update_plan_sections:write',
      'update_risk_strategy:write',
    ]);
    const writes = registry.forDomains(['azure']).filter((tool) => tool.kind !== 'read');
    expect(writes.map((t) => t.name).sort()).toEqual([
      'add_comment',
      'add_link_to_work_item',
      'attach_file_to_work_item',
      'create_test_plan',
      'create_test_suite',
      'update_work_item_fields',
      'upload_risk_matrix',
    ]);
    const names = registry.modelTools(['plan']).map((t) => t.function.name);
    expect(names).toEqual([
      'plan',
      'answer',
      'switch_domains',
      'remember',
      'search_plans',
      'get_plan',
      'generate_scenarios',
      'edit_draft_scenarios',
      'save_test_plan',
      'read_plan_scenarios',
      'edit_plan_scenarios',
      'remove_user_story_from_plan',
      'update_plan_sections',
      'update_risk_strategy',
      'export_scenarios',
    ]);
  });
});
