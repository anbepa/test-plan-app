import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { QA_AGENT_PROMPTS } from '../../config/qa-agent-prompts.config';
import { freshStatusTool, needsFreshStatus } from './qa-agent-calls';

describe('Agente de QA · estados de pipeline sin consultar', () => {
  const question = 'Consulta stabilization_status del release 2735293 y dime el resultado.';
  const invented = 'Release 2735293: succeeded — la suite terminó sin fallos.';

  it('devuelve la respuesta si da un estado sin haber llamado ninguna herramienta en el turno', () => {
    expect(needsFreshStatus(question, invented, [new HumanMessage(question)])).toBeTrue();
  });

  it('acepta la respuesta cuando en el turno se consultó una herramienta externa', () => {
    const called = new AIMessage({
      content: '',
      tool_calls: [{ id: '1', name: 'stabilization_status', args: { release_id: 2735293 } }],
    });
    expect(needsFreshStatus(question, invented, [called])).toBeFalse();
  });

  it('herramientas locales (plan, remember) no cuentan como consulta', () => {
    const local = new AIMessage({ content: '', tool_calls: [{ id: '1', name: 'plan', args: { steps: ['x'] } }] });
    expect(needsFreshStatus(question, invented, [local])).toBeTrue();
  });

  it('solo insiste una vez', () => {
    const nudged = new ToolMessage({ content: QA_AGENT_PROMPTS.FRESH_STATUS, tool_call_id: '1' });
    expect(needsFreshStatus(question, invented, [nudged])).toBeFalse();
  });

  it('no aplica a preguntas que no piden estado de build/release/pipeline', () => {
    expect(needsFreshStatus('Explícame qué es un release', 'Un release falló cuando…', [])).toBeFalse();
    expect(needsFreshStatus('¿Cómo va el build?', 'Te explico cómo funciona el build.', [])).toBeFalse();
  });

  it('reconoce palabras con tilde (pasó, falló)', () => {
    expect(needsFreshStatus('¿Pasó la estabilización?', 'Sí, pasó.', [])).toBeTrue();
  });

  it('elige la herramienta de estado que se fuerza tras el aviso', () => {
    const all = ['stabilization_status', 'automation_build_status', 'inspect_pipeline'];
    expect(freshStatusTool('estado de la estabilización del release 2735293', all)).toBe('stabilization_status');
    expect(freshStatusTool('¿Cómo va el build de la rama?', all)).toBe('automation_build_status');
    expect(freshStatusTool('estado del pipeline 42727', all)).toBe('inspect_pipeline');
    expect(freshStatusTool('estado del release', ['inspect_pipeline'])).toBe('inspect_pipeline');
    expect(freshStatusTool('estado del build', [])).toBeUndefined();
  });
});
