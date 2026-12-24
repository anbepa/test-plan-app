import type { CodeExplorationInput } from '@domain/models/code-agent.model';
import { CODE_AGENT_PROMPTS } from '../config/code-agent-prompts.config';
import { AiQuotaError } from './ai-quota';
import { type ChatMessage, type CodeAgentGateway, CodeAgentRunner } from './code-agent-runner';

type Reply = Partial<ChatMessage> | Error;
type Sent = { messages: ChatMessage[]; forceFinish: boolean };

const call = (name: string, args: object = {}, id = name): Reply => ({
  tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});
const finish = (technical_context: string): Reply => call('finish', { technical_context });

const MANUAL = {
  target: {
    project: 'P',
    repositoryId: 'R',
    repositoryName: 'APP_ms',
    branch: 'feature/x',
    commitId: 'c1',
    scopePath: '/',
  },
  mode: 'criteria',
  description: 'Como usuario quiero pagar',
  acceptanceCriteria: '',
  userRequest: '',
} as unknown as CodeExplorationInput;
const LINKED = { ...MANUAL, target: null, workItemId: 7 } as CodeExplorationInput;

/** Ejecuta el agente con respuestas escritas a mano: sin red ni IA. */
function setup(reply: (step: number) => Reply, changedFile?: { path: string; diff?: string }, fileSize = 10) {
  const sent: Sent[] = [];
  const events: string[] = [];
  const gateway = {
    llm: async (messages: ChatMessage[], options: { forceFinish: boolean }) => {
      sent.push({ messages: JSON.parse(JSON.stringify(messages)), forceFinish: options.forceFinish });
      const next = reply(sent.length);
      if (next instanceof Error) throw next;
      return {
        message: { role: 'assistant', content: '', ...next },
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      };
    },
    getTree: async () => ({ files: ['/src/a.ts', '/src/b.ts'] }),
    readFiles: async (_ref: unknown, files: { path: string }[]) =>
      files.map((f) => ({ path: f.path, content: 'x'.repeat(fileSize), startLine: 1, endLine: 1, totalLines: 1 })),
    getWorkItemChanges: async () => ({
      workItemId: 7,
      groups: [
        {
          projectId: 'P',
          repositoryId: 'R',
          repositoryName: 'APP_ms',
          targetBranch: 'main',
          sourceBranches: [],
          prs: [],
          commits: [],
          lastDate: null,
          lastCommit: 'c1',
          alsoMergedInto: [],
          files: [{ path: changedFile?.path, changeType: 'edit', baseCommit: 'c0', targetCommit: 'c1' }],
        },
      ],
    }),
    getFileDiff: async () => ({ path: changedFile?.path, diff: changedFile?.diff, added: 1, removed: 0 }),
  } as unknown as CodeAgentGateway;
  const run = (input = MANUAL, isCancelled = () => false) =>
    new CodeAgentRunner(gateway).run(input, (event) => events.push(event.message), isCancelled);
  return { run, sent, events };
}

describe('Contexto técnico · ciclo del agente de código', () => {
  it('lee, recibe el resultado y termina con finish', async () => {
    const { run, sent, events } = setup((step) =>
      step === 1 ? call('read_files', { files: [{ path: '/src/a.ts' }] }) : finish('## Reglas del código\nlisto'),
    );
    const result = await run();
    expect(result?.context).toContain('listo');
    expect(result?.filesReviewed).toEqual(['/src/a.ts']);
    expect(result?.stats).toEqual(jasmine.objectContaining({ llmCalls: 2, promptTokens: 200, completionTokens: 20 }));
    expect(sent[1].messages.slice(-2).map((m) => m.role)).toEqual(['assistant', 'tool']);
    expect(sent[1].messages.at(-1)?.tool_call_id).toBe('read_files');
    expect(events.filter((e) => e.startsWith('Paso'))).toEqual(['Paso 1: analizando…', 'Paso 2: analizando…']);
  });

  it('una respuesta en texto también cierra; vacía es un error', async () => {
    expect((await setup(() => ({ content: 'contexto en texto' })).run())?.context).toContain('contexto en texto');
    await expectAsync(setup(() => ({ content: ' ' })).run()).toBeRejectedWithError(/no devolvió contexto técnico/);
  });

  it('sin reglas del código lo pide una sola vez, en finish y en texto', async () => {
    const file = { path: '/src/pago/PagoUseCase.java', diff: '@@ -1 +1 @@\n+ if (monto > 0)' };
    const viaFinish = setup(() => finish('sin reglas'), file);
    expect((await viaFinish.run(LINKED))?.context).toContain('sin reglas');
    expect(viaFinish.sent.length).toBe(2);
    expect(viaFinish.sent[1].messages.at(-1)?.role).toBe('tool');
    expect(viaFinish.events.some((e) => e.startsWith('🔁'))).toBeTrue();
    const viaText = setup(() => ({ content: 'sin reglas' }), file);
    await viaText.run(LINKED);
    expect(viaText.sent.length).toBe(2);
    expect(viaText.sent[1].messages.at(-1)?.role).toBe('user');
  });

  it('si no revisó la pantalla que cambió la HU lo pide una sola vez', async () => {
    const path = '/src/app/pago/pago.component.html';
    const { run, sent, events } = setup(() => finish('listo [RT-01]'), { path });
    await run(LINKED);
    expect(sent.length).toBe(2);
    expect(sent[1].messages.at(-1)?.content).toBe(CODE_AGENT_PROMPTS.FRONT_PENDING([`${path} (repo APP_ms)`]));
    expect(events.some((e) => e.startsWith('🖥️'))).toBeTrue();
  });

  it('al llegar a 10 pasos obliga a cerrar; si no cierra, es un error', async () => {
    const closes = setup((step) => (step <= 10 ? call('list_files', { contains: `n${step}` }) : finish('cierre')));
    expect((await closes.run())?.context).toContain('cierre');
    expect(closes.sent.map((s) => s.forceFinish)).toEqual([...Array(10).fill(false), true]);
    expect(closes.sent[10].messages.at(-1)?.content).toBe(CODE_AGENT_PROMPTS.FORCE_FINISH);
    const stuck = setup(() => call('list_files'));
    await expectAsync(stuck.run()).toBeRejectedWithError(/dentro del presupuesto/);
    expect(stuck.sent.length).toBe(11);
  });

  it('al cancelar no hace más llamadas y no devuelve nada', async () => {
    const state = setup(() => call('list_files'));
    expect(await state.run(MANUAL, () => state.sent.length >= 2)).toBeNull();
    expect(state.sent.length).toBe(2);
  });

  it('un error del proveedor llega igual y no se repite la llamada', async () => {
    const quota = new AiQuotaError('Sin cupo.');
    const { run, sent } = setup(() => quota);
    await expectAsync(run()).toBeRejectedWith(quota);
    expect(sent.length).toBe(1);
  });

  it('cada paso reenvía idéntico lo anterior (lo repetido cuesta mucho menos)', async () => {
    const { run, sent } = setup(
      (step) =>
        step <= 9 ? call('read_files', { files: [{ path: `/src/f${step}.ts` }] }, `id${step}`) : finish('fin'),
      undefined,
      4000,
    );
    await run();
    sent.slice(1).forEach(({ messages }, i) => {
      const before = sent[i].messages;
      const same = JSON.stringify(messages.slice(0, before.length)) === JSON.stringify(before);
      expect(same)
        .withContext(`paso ${i + 2}`)
        .toBeTrue();
    });
  });
});
