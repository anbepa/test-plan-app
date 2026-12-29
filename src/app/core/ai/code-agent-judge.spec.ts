import type { CodeAgentEvent, CodeExplorationInput } from '@domain/models/code-agent.model';
import { AiQuotaError } from './ai-quota';
import { criteriaBatches, judgeCriteria } from './code-agent-judge';
import type { ChatMessage, CodeAgentGateway, CodeAgentResult } from './code-agent-types';

const id = (n: number) => `CA-${String(n).padStart(2, '0')}`;
const criteria = (total: number) =>
  Array.from({ length: total }, (_, index) => `- **${id(index + 1)}** Criterio ${index + 1}`).join('\n');
const verdict = (ids: string[], status = 'IMPLEMENTADO') =>
  ['## Cobertura de criterios en el código', ...ids.map((ca) => `- [${ca}] "x" → ${status}. Reglas: ninguna`)].join(
    '\n',
  );
/** Criterios que pide evaluar la pregunta (todos si no dice cuáles). */
const asked = (text: string, total: number): string[] =>
  /evalúa SOLO estos criterios[^:]*: ([^.]*)\./.exec(text)?.[1].split(', ') ??
  Array.from({ length: total }, (_, index) => id(index + 1));

function judge(total: number, reply: (ids: string[], call: number, text: string) => string) {
  const events: CodeAgentEvent[] = [];
  const questions: string[] = [];
  const llm = jasmine.createSpy('llm').and.callFake(async (messages: ChatMessage[]) => {
    const text = String(messages[1].content);
    questions.push(text);
    return { message: { role: 'assistant', content: reply(asked(text, total), questions.length, text) } };
  });
  const stats = { llmCalls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0 } as CodeAgentResult['stats'];
  const run = () =>
    judgeCriteria(
      { gateway: { llm } as unknown as CodeAgentGateway, emit: (e) => events.push(e), isCancelled: () => false, stats },
      { description: 'HU', acceptanceCriteria: criteria(total) } as CodeExplorationInput,
      '## Reglas del código\n- [RT-01] (CAMBIO HU) Regla. Código: `x` Fuente: A.java:1',
    );
  const idsOf = (coverage: string) => coverage.split('\n').map((line) => /CA-\d+/.exec(line)?.[0]);
  return { run, events, questions, stats, idsOf };
}

describe('judgeCriteria', () => {
  it('reparte los criterios en grupos parejos solo cuando son muchos', () => {
    const ids = (total: number) => Array.from({ length: total }, (_, index) => id(index + 1));
    expect(criteriaBatches(ids(10)).length).toBe(1);
    expect(criteriaBatches(ids(12)).map((group) => group.length)).toEqual([6, 6]);
    expect(criteriaBatches(ids(25)).map((group) => group.length)).toEqual([9, 9, 7]);
    expect(criteriaBatches([])).toEqual([[]]);
  });

  it('con 25 criterios evalúa todos, en orden y con dos votos por grupo', async () => {
    const { run, questions, stats, idsOf, events } = judge(25, (ids) => verdict(ids));
    const coverage = await run();
    expect(idsOf(coverage)).toEqual(Array.from({ length: 25 }, (_, index) => id(index + 1)));
    expect(questions.length).toBe(6);
    expect(stats.llmCalls).toBe(6);
    expect(events).toEqual([]);
  });

  it('con pocos criterios pregunta por todos a la vez', async () => {
    const { run, questions } = judge(5, (ids) => verdict(ids));
    await run();
    expect(questions.length).toBe(2);
    expect(questions[0]).not.toContain('evalúa SOLO estos criterios');
  });

  it('si la respuesta llegó cortada, vuelve a preguntar solo por los que faltan', async () => {
    const { run, questions, idsOf, events } = judge(5, (ids, call) => verdict(call <= 2 ? ids.slice(0, 3) : ids));
    expect(idsOf(await run())).toEqual(['CA-01', 'CA-02', 'CA-03', 'CA-04', 'CA-05']);
    expect(questions.length).toBe(3);
    expect(questions[2]).toContain('CA-04, CA-05.');
    expect(questions[2]).toContain('FORMATO COMPACTO');
    expect(events.map((event) => event.type)).toEqual(['progress']);
  });

  it('avisa los criterios que siguen sin veredicto', async () => {
    const { run, events } = judge(3, (_ids, call) => verdict(call <= 2 ? ['CA-01', 'CA-02'] : []));
    await run();
    expect(events.at(-1)).toEqual({ type: 'tool', message: '⚠️ Sin contrastar con el código: CA-03.' });
  });

  it('con el cupo agotado no insiste', async () => {
    const { run, questions } = judge(3, () => {
      throw new AiQuotaError();
    });
    expect(await run()).toBe('');
    expect(questions.length).toBe(2);
  });
});
