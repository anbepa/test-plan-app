import { asksForDiagram, DIAGRAM_RULES } from './diagram-prompts';
import { HU_AGENT_PROMPTS } from './hu-agent-prompts.config';
import { QA_AGENT_PROMPTS } from './qa-agent-prompts.config';

describe('reglas de los diagramas', () => {
  it('reconoce el pedido y también la pregunta que sigue a un diagrama ya dibujado', () => {
    for (const question of ['Dame el diagrama E2E de la HU 7', 'dibújame cómo se crea', 'Muéstrame el flujo e2e']) {
      expect(asksForDiagram(question)).withContext(question).toBeTrue();
    }
    expect(asksForDiagram('¿Cuántos planes tengo?', ['Tienes 25'])).toBeFalse();
    expect(asksForDiagram('agrega la tabla de clientes', ['### Mapa\n```mermaid\nflowchart TD\n```'])).toBeTrue();
  });

  it('las comparten el Agente HU y el Agente de QA, que solo las recibe cuando hacen falta', () => {
    expect(HU_AGENT_PROMPTS.SYSTEM(true, 8)).toContain(DIAGRAM_RULES);
    expect(QA_AGENT_PROMPTS.SYSTEM(['codigo'], 8, true, 'hoy', true)).toContain(DIAGRAM_RULES);
    expect(QA_AGENT_PROMPTS.SYSTEM(['codigo'], 8, true, 'hoy')).not.toContain(DIAGRAM_RULES);
  });
});
