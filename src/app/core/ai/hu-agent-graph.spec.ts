import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { ChatMessage } from './code-agent-runner';
import {
  GatewayChatModel,
  GatewayLlm,
  PROVIDER_TOOL_CALLS,
  fromChatMessage,
  fromProviderMessage,
  toChatMessage,
} from './gateway-chat-model';
import { HuAgentGateway, HuAgentHu, HuAgentMemory, HuAgentRunner } from './hu-agent-runner';
import { huAgentGraph } from './hu-agent-graph';

const HU: HuAgentHu = {
  id: '8104789',
  title: 'Cargar archivo de mantenimientos masivos',
  description: 'Como ejecutor quiero cargar un XLSX con cambios de comisión.',
  criteria: 'CA-01 Si el archivo es válido se muestra "Carga exitosa".',
  scenarios: '1. Carga exitosa de XLSX (Positivo)',
};
const MEMORY: HuAgentMemory = { technicalContext: '', notes: [], history: [] };

let seq = 0;
function call(name: string, args: unknown, raw?: string): NonNullable<ChatMessage['tool_calls']>[number] {
  return {
    id: `t${++seq}`,
    type: 'function',
    function: { name, arguments: raw ?? JSON.stringify(args) },
  };
}
function assistant(calls: ReturnType<typeof call>[], content = ''): ChatMessage {
  return { role: 'assistant', content, tool_calls: calls };
}

describe('GatewayChatModel · adaptador LangChain', () => {
  it('convierte ida y vuelta los mensajes sin perder las llamadas ni el razonamiento', () => {
    const original: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'pregunta' },
      { ...assistant([call('search_code', { query: 'Foo' })], 'buscando'), reasoning_content: 'pienso…' },
      { role: 'tool', tool_call_id: 't1', content: 'resultado' },
    ];
    const lc = original.map(fromChatMessage);
    expect(lc[0]).toEqual(jasmine.any(SystemMessage));
    expect(lc[1]).toEqual(jasmine.any(HumanMessage));
    expect(lc[2]).toEqual(jasmine.any(AIMessage));
    expect(lc[3]).toEqual(jasmine.any(ToolMessage));
    expect((lc[2] as AIMessage).tool_calls?.[0]).toEqual(
      jasmine.objectContaining({ name: 'search_code', args: { query: 'Foo' } }),
    );
    // Lo que se reenvía al proveedor es idéntico a lo que mandó.
    expect(lc.map(toChatMessage)).toEqual(original);
  });

  it('una llamada con JSON cortado queda como inválida pero se reenvía tal cual', () => {
    const cut = call('answer', null, '{"answer": "La respuesta se cor');
    const ai = fromProviderMessage(assistant([cut]), undefined, true);
    expect(ai.tool_calls).toEqual([]);
    expect(ai.invalid_tool_calls?.[0]).toEqual(jasmine.objectContaining({ name: 'answer' }));
    expect(ai.additional_kwargs[PROVIDER_TOOL_CALLS]).toEqual([cut]);
    expect(ai.response_metadata['finish_reason']).toBe('length');
    expect(toChatMessage(ai).tool_calls).toEqual([cut]);
  });

  it('traduce el uso de tokens, incluido el caché', () => {
    const ai = fromProviderMessage(
      { role: 'assistant', content: 'ok' },
      { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80 },
    );
    expect(ai.usage_metadata).toEqual({
      input_tokens: 100,
      output_tokens: 20,
      total_tokens: 120,
      input_token_details: { cache_read: 80 },
    });
    expect(ai.response_metadata['finish_reason']).toBe('stop');
  });

  it('pasa herramientas, herramienta obligada y streaming al proveedor', async () => {
    const llm = jasmine.createSpy<GatewayLlm>('llm').and.callFake(async (_messages, options) => {
      options.onText?.('parcial');
      return { message: { role: 'assistant', content: 'listo' } };
    });
    const onText = jasmine.createSpy('onText');
    const tools = [{ type: 'function', function: { name: 'answer' } }];
    const result = await new GatewayChatModel(llm).invoke([new HumanMessage('hola')], {
      tools,
      forceTool: 'answer',
      onText,
    });
    expect(result.content).toBe('listo');
    expect(llm).toHaveBeenCalledWith([{ role: 'user', content: 'hola' }], { tools, forceTool: 'answer', onText });
    expect(onText).toHaveBeenCalledWith('parcial');
  });
});

describe('Grafo LangGraph del agente HU', () => {
  it('se compila con los nodos del ciclo', () => {
    const nodes = Object.keys(huAgentGraph.getGraph().nodes);
    expect(nodes).toEqual(jasmine.arrayContaining(['agent', 'tools', 'text', 'continue_answer']));
  });

  it('lee el código en paralelo (máximo 3 a la vez) y entrega los resultados en el orden pedido', async () => {
    let active = 0;
    let peak = 0;
    const runTool = jasmine.createSpy('runTool').and.callFake(async (_name: string, args: { query: string }) => {
      active++;
      peak = Math.max(peak, active);
      // La primera tarda más: si se ejecutara en serie o se desordenara, se notaría.
      await new Promise((resolve) => setTimeout(resolve, args.query === 'q1' ? 60 : 20));
      active--;
      return `resultado ${args.query}`;
    });
    const queries = ['q1', 'q2', 'q3', 'q4', 'q5'];
    const turns: ChatMessage[] = [
      assistant(queries.map((query) => call('search_code', { query }))),
      assistant([call('answer', { answer: 'Respuesta con el código leído.' })]),
    ];
    const received: ChatMessage[][] = [];
    const llm: HuAgentGateway['llm'] = async (messages) => {
      received.push(messages);
      return { message: turns[Math.min(received.length - 1, turns.length - 1)] };
    };

    const started = Date.now();
    const result = await new HuAgentRunner({ llm, openCode: async () => ({ label: 'repo', runTool }) }).ask(
      '¿Dónde se valida?',
      HU,
      MEMORY,
    );

    expect(result?.answer).toBe('Respuesta con el código leído.');
    expect(runTool).toHaveBeenCalledTimes(5);
    expect(peak).toBe(3);
    expect(Date.now() - started).toBeLessThan(5 * 40); // en serie serían ≥ 140 ms solo de lecturas
    const toolResults = received[1].filter((m) => m.role === 'tool').map((m) => m.content);
    expect(toolResults).toEqual(queries.map((q) => `resultado ${q}`));
  });

  it('cancelar corta la llamada en curso al modelo y devuelve null', async () => {
    let cancelled = false;
    let aborted = false;
    const llm: HuAgentGateway['llm'] = () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ message: assistant([call('answer', { answer: 'tarde' })]) }), 5000);
        setTimeout(() => (cancelled = true), 50);
        // LangChain rechaza la invocación al abortar; el proveedor sigue, pero su respuesta se ignora.
        const check = setInterval(() => {
          if (cancelled) {
            aborted = true;
            clearInterval(check);
            clearTimeout(timer);
          }
        }, 10);
      });

    const started = Date.now();
    const result = await new HuAgentRunner({ llm, openCode: null }).ask(
      'pregunta',
      HU,
      MEMORY,
      () => {},
      () => cancelled,
    );

    expect(result).toBeNull();
    expect(aborted).toBeTrue();
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('si el modelo nunca llama a answer, termina con el presupuesto y no se queda en un ciclo', async () => {
    const llm = jasmine.createSpy<HuAgentGateway['llm']>('llm').and.callFake(async () => ({
      message: assistant([call('plan', { steps: ['otra vez'], needs_code: false })]),
    }));

    const result = await new HuAgentRunner({ llm, openCode: null }).ask('pregunta', HU, MEMORY);

    expect(result).not.toBeNull();
    expect(result!.answer.length).toBeGreaterThan(0);
    expect(llm.calls.count()).toBeLessThan(20);
  });
});
