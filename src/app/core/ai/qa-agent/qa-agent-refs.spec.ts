import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { usedRefs } from './qa-agent-refs';

const PLAN = '11111111-2222-4333-8444-555555555555';
const turn = (id: string, name: string, args: Record<string, unknown>, result: string) => [
  new AIMessage({ content: '', tool_calls: [{ id, name, args }] }),
  new ToolMessage({ tool_call_id: id, content: result }),
];

describe('Agente de QA · ids usados en la conversación', () => {
  it('guarda el plan y la ejecución con su nombre, tomado de las tablas o encabezados', () => {
    const messages = [
      ...turn('a', 'search_plans', { text: 'x' }, `| Id | Título |\n|---|---|\n| ${PLAN} | Plan Sprint 1 | 5 |`),
      ...turn('b', 'read_plan_scenarios', { plan_id: PLAN, hu_id: '1' }, '# Escenarios'),
      ...turn('c', 'read_test_run', { run_id: 'tr-abc123' }, 'Test Run tr-abc123 «Regresión» · Completed'),
    ];
    expect(usedRefs([], messages)).toEqual([
      `plan de la app ${PLAN} «Plan Sprint 1»`,
      'ejecución tr-abc123 «Regresión»',
    ]);
  });

  it('no guarda ids que fallaron ni repetidos, y deja al final el más reciente', () => {
    const previous = [`plan de la app ${PLAN} «Plan Sprint 1»`, 'ejecución tr-vieja'];
    const messages = [
      ...turn('a', 'read_test_run', { run_id: 'tr-inventada' }, 'Error: No existe la ejecución'),
      ...turn('b', 'get_plan', { id: PLAN }, `Plan ${PLAN} «Plan Sprint 1»`),
    ];
    expect(usedRefs(previous, messages)).toEqual(['ejecución tr-vieja', `plan de la app ${PLAN} «Plan Sprint 1»`]);
  });
});
