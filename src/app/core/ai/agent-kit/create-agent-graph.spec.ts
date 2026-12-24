import { Annotation, END } from '@langchain/langgraph';
import { AIMessage } from '@langchain/core/messages';
import type { ChatMessage, LlmUsage } from '../code-agent-runner';
import { fromProviderMessage, PROVIDER_TOOL_CALLS } from '../gateway-chat-model';
import {
  addUsage,
  createAgentGraph,
  createLimiter,
  emptyStats,
  errorText,
  isTruncated,
  parseArgs,
  partialAnswer,
  rawCalls,
  recursionLimitFor,
  replyText,
} from './create-agent-graph';

const TestState = Annotation.Root({
  trail: Annotation<string[]>({ reducer: (a: string[], b: string[]) => a.concat(b), default: () => [] }),
  step: Annotation<number>({ reducer: (_a: number, b: number) => b, default: () => 0 }),
  next: Annotation<string>({ reducer: (_a: string, b: string) => b, default: () => '' }),
  done: Annotation<boolean>({ reducer: (_a: boolean, b: boolean) => b, default: () => false }),
});
type S = typeof TestState.State;

/** Guion: qué hace el agente en cada paso. */
function build(script: string[], withExtras = false) {
  return createAgentGraph({
    name: 'test-agent',
    state: TestState,
    nodes: {
      agent: (state: S) => ({ step: state.step + 1, next: script[state.step] ?? 'end', trail: ['agent'] }),
      tools: () => ({ trail: ['tools'] }),
      text: () => ({ trail: ['text'], done: true }),
      continueAnswer: () => ({ trail: ['continue'] }),
      ...(withExtras
        ? {
            route: () => ({ trail: ['route'] }),
            approval: (state: S) => ({ trail: [`approval:${state.next}`] }),
          }
        : {}),
    },
    routeAfterAgent: (state: S) =>
      state.next === 'end'
        ? END
        : ((state.next.startsWith('approval') ? 'approval' : state.next) as
            'tools' | 'approval' | 'text' | 'continue_answer'),
    routeToAgentOrEnd: (state: S) => (state.done ? END : 'agent'),
    routeAfterApproval: (state: S) => (state.next === 'approval-ok' ? 'tools' : 'agent'),
  });
}

async function trail(graph: ReturnType<typeof build>): Promise<string[]> {
  const result = (await graph.invoke({}, { recursionLimit: 50 })) as S;
  return result.trail;
}

describe('agent-kit / createAgentGraph', () => {
  it('arma los nodos comunes y sin route ni approval si no se piden', () => {
    const nodes = Object.keys(build([]).getGraph().nodes);
    expect(nodes).toEqual(jasmine.arrayContaining(['agent', 'tools', 'text', 'continue_answer']));
    expect(nodes).not.toContain('route');
    expect(nodes).not.toContain('approval');
  });

  it('agent → tools → agent → text → fin', async () => {
    expect(await trail(build(['tools', 'text']))).toEqual(['agent', 'tools', 'agent', 'text']);
  });

  it('continue_answer termina el grafo', async () => {
    expect(await trail(build(['continue_answer', 'tools']))).toEqual(['agent', 'continue']);
  });

  it('con route y approval: route va primero; approval aprobada pasa a tools, rechazada vuelve al agente', async () => {
    const graph = build(['approval-ok', 'approval-no', 'text'], true);
    expect(Object.keys(graph.getGraph().nodes)).toEqual(jasmine.arrayContaining(['route', 'approval']));
    expect(await trail(graph)).toEqual([
      'route',
      'agent',
      'approval:approval-ok',
      'tools',
      'agent',
      'approval:approval-no',
      'agent',
      'text',
    ]);
  });

  it('recursionLimitFor cuenta dos nodos por paso', () => {
    expect(recursionLimitFor(10)).toBe(26);
    expect(recursionLimitFor(10, 2)).toBe(30);
  });
});

describe('agent-kit / utilidades', () => {
  const call = (name: string, args: string) => ({
    id: name,
    type: 'function' as const,
    function: { name, arguments: args },
  });

  it('rawCalls ignora llamadas sin nombre', () => {
    const reply = new AIMessage({
      content: '',
      additional_kwargs: { [PROVIDER_TOOL_CALLS]: [call('plan', '{}'), { id: 'x', function: {} }] },
    });
    expect(rawCalls(reply).map((c) => c.function.name)).toEqual(['plan']);
    expect(rawCalls(new AIMessage('hola'))).toEqual([]);
  });

  it('replyText, isTruncated y partialAnswer', () => {
    const cut = new AIMessage({
      content: '',
      additional_kwargs: { [PROVIDER_TOOL_CALLS]: [call('answer', '{"answer":"Respuesta a medi')] },
      response_metadata: { finish_reason: 'length' },
    });
    expect(isTruncated(cut)).toBeTrue();
    expect(partialAnswer(cut)).toBe('Respuesta a medi');
    expect(replyText(new AIMessage('texto'))).toBe('texto');
    expect(partialAnswer(new AIMessage('  solo texto '))).toBe('solo texto');
    expect(isTruncated(new AIMessage('x'))).toBeFalse();
  });

  it('addUsage dice si DeepSeek razonó de verdad y con qué esfuerzo respondió Copilot', () => {
    const answer = (usage?: LlmUsage, reasoning?: string) =>
      fromProviderMessage({ role: 'assistant', content: 'ok', reasoning_content: reasoning } as ChatMessage, usage);
    expect(addUsage(emptyStats(), answer({ prompt_tokens: 1 })).deep).toBeUndefined();
    const copilot = addUsage(emptyStats(), answer({ reasoning_effort: 'high' }));
    expect([copilot.deep, copilot.effort]).toEqual([undefined, 'high']);
    expect(addUsage(emptyStats(), answer(undefined, 'pienso')).deep).toBeTrue();
    // Un paso que solo redacta no borra que antes razonó.
    expect(addUsage({ ...emptyStats(), deep: true }, answer({ prompt_tokens: 1 })).deep).toBeTrue();
  });

  it('addUsage recuerda el modelo que eligió Copilot en «Automático»', () => {
    const step = (usage: LlmUsage) => fromProviderMessage({ role: 'assistant', content: 'ok' } as ChatMessage, usage);
    const stats = addUsage(emptyStats(), step({ auto_model: 'liviano' }));
    expect(stats.autoModel).toBe('liviano');
    expect(addUsage(emptyStats(), step({ prompt_tokens: 1 })).autoModel).toBeUndefined();
  });

  it('addUsage suma llamadas y tokens', () => {
    const reply = new AIMessage({ content: 'x' });
    reply.usage_metadata = {
      input_tokens: 10,
      output_tokens: 5,
      total_tokens: 15,
      input_token_details: { cache_read: 4 },
    };
    const stats = addUsage(addUsage(emptyStats(), reply), reply);
    expect(stats).toEqual(
      jasmine.objectContaining({ llmCalls: 2, promptTokens: 20, completionTokens: 10, cachedTokens: 8 }),
    );
  });

  it('parseArgs devuelve objeto vacío si el JSON no sirve', () => {
    expect(parseArgs('{"a":1}')).toEqual({ a: 1 });
    expect(parseArgs('{roto')).toEqual({});
    expect(parseArgs('[1,2]')).toEqual({});
    expect(parseArgs('')).toEqual({});
  });

  it('errorText', () => {
    expect(errorText({ error: { message: 'a' } })).toBe('a');
    expect(errorText(new Error('b'))).toBe('b');
    expect(errorText(null)).toBe('error');
  });

  it('createLimiter no deja pasar más de N a la vez', async () => {
    const limiter = createLimiter(2);
    let active = 0;
    let peak = 0;
    const task = async () => {
      await limiter.acquire();
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      limiter.release();
    };
    await Promise.all([task(), task(), task(), task(), task()]);
    expect(peak).toBe(2);
    expect(active).toBe(0);
  });
});
