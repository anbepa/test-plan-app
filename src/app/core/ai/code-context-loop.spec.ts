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
  return { run, sent, events, gateway };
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

  it('a mitad de la exploración recuerda los criterios y las pantallas que faltan, sin pedirlo otra vez al cerrar', async () => {
    const path = '/src/app/pago/pago.component.html';
    const { run, sent } = setup((step) => (step < 5 ? call('list_files') : finish('listo [RT-01]')), { path });
    await run({ ...LINKED, acceptanceCriteria: '- **CA-01** Pagar\n- **CA-02** Anular' });
    const notices = sent.map(({ messages }) => messages.filter((m) => m.role === 'user').length - 1);
    expect(notices).toEqual([0, 0, 0, 1, 1]);
    const notice = String(sent[3].messages.at(-1)?.content);
    expect(notice).toContain('(CA-01 a CA-02)');
    expect(notice).toContain(`${path} (repo APP_ms)`);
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

  it('usa la lista de criterios que se terminó de armar mientras bajaba el código', async () => {
    const { run, sent } = setup(() => finish('fin'));
    await run({ ...MANUAL, acceptanceCriteria: 'crudos', numberedCriteria: Promise.resolve('- **CA-01** Pagar') });
    expect(sent[0].messages[1].content).toContain('- **CA-01** Pagar');
    expect(sent[0].messages[1].content).not.toContain('crudos');
  });

  it('las lecturas de un mismo paso van a la vez y cada respuesta queda con su llamada', async () => {
    const { run, sent, gateway } = setup((step) =>
      step === 1
        ? {
            tool_calls: ['a', 'b'].map((name) => ({
              id: name,
              type: 'function' as const,
              function: { name: 'read_files', arguments: JSON.stringify({ files: [{ path: `/src/${name}.ts` }] }) },
            })),
          }
        : finish('fin'),
    );
    let active = 0;
    let most = 0;
    const read = gateway.readFiles;
    gateway.readFiles = async (...args) => {
      most = Math.max(most, ++active);
      await new Promise((done) => setTimeout(done, args[1][0].path.includes('a.ts') ? 20 : 1));
      active--;
      return read(...args);
    };
    await run();
    expect(most).toBe(2);
    const answers = sent[1].messages.slice(-2);
    expect(answers.map((m) => m.tool_call_id)).toEqual(['a', 'b']);
    expect(answers[0].content).toContain('/src/a.ts');
  });

  it('ubica en el aplicativo los textos de los criterios antes del primer paso, sin pruebas y con tope por texto', async () => {
    const { run, sent, gateway } = setup(() => finish('fin'));
    const match = (path: string, line = 1) => ({
      repositoryName: 'APP_Front',
      path,
      line,
      text: '<button>Anular mantenimiento</button>',
    });
    const search = jasmine.createSpy('searchApp').and.resolveTo({
      matches: [match('/a.spec.ts'), ...[1, 2, 3, 4].map((line) => match('/detalle.html', line))],
      totalCount: 5,
    });
    gateway.searchApp = search;
    await run({ ...MANUAL, acceptanceCriteria: 'Botón “Anular mantenimiento” y mensaje “No existe en el código”' });
    const prompt = String(sent[0].messages[1].content);
    expect(prompt).toContain('- “Anular mantenimiento” → APP_Front:/detalle.html:1: <button>');
    expect(prompt.match(/→ APP_Front:/g)?.length).toBe(3);
    expect(prompt).toContain('CÓDIGO YA LEÍDO');
    expect(prompt).not.toContain('a.spec.ts');
    expect(search.calls.first().args[2]).toEqual(['Anular mantenimiento', 'No existe en el código']);
  });

  describe('HU con cientos de archivos cambiados', () => {
    const files = Array.from({ length: 700 }, (_, i) => `/src/modulo${i}/Archivo${i}Service.java`);
    const target = '/src/pagos/PagarFacturaUseCase.java';
    const old = '/src/zz/ViejoAdapter.java';
    const all = [...files, target, old].map((path) => ({
      path,
      changeType: 'edit',
      baseCommit: 'c0',
      targetCommit: 'c1',
    }));

    function big(context: string) {
      const state = setup(() => finish(context), { path: target });
      const group = { projectId: 'P', repositoryId: 'R', repositoryName: 'APP_ms', targetBranch: 'main', files: all };
      const empty = { sourceBranches: [], prs: [], commits: [], lastDate: null, lastCommit: 'c1', alsoMergedInto: [] };
      state.gateway.getWorkItemChanges = async () => ({ workItemId: 7, groups: [{ ...group, ...empty }] }) as never;
      const diffs = spyOn(state.gateway, 'getFileDiff').and.callFake(
        async (_ref, change) =>
          ({ path: change.path, diff: `@@ -1 +1 @@\n+ 5| ${'x'.repeat(200)}`, added: 1, removed: 0 }) as never,
      );
      const asked = () => diffs.calls.allArgs().map(([, change]) => change.path);
      return { ...state, asked, run: () => state.run({ ...LINKED, description: 'Pagar factura' }) };
    }

    it('descarga y lista solo los más relacionados', async () => {
      const { run, asked, sent } = big('## Reglas del código\n- [RT-01] (EXISTENTE) paga');
      await run();
      expect(asked().length).toBe(60);
      expect(asked()).toContain(target);
      const prompt = String(sent[0].messages[1].content);
      expect(prompt.match(/\(usa diff_file\)/g)?.length).toBe(120);
      expect(prompt).toMatch(/…y \d+ archivo\(s\) cambiados menos relacionados/);
    });

    it('al cerrar baja el diff de lo que citan las reglas para revisar si es un cambio de la HU', async () => {
      const rules = `- [RT-01] (CAMBIO HU) uno. Fuente: ${old}:5\n- [RT-02] (CAMBIO HU) dos. Fuente: ${old}:90`;
      const { run, asked } = big(`## Reglas del código\n${rules}`);
      const result = await run();
      expect(asked().at(-1)).toBe(old);
      expect(result?.context).toContain('[RT-01] (CAMBIO HU)');
      expect(result?.context).toContain('[RT-02] (EXISTENTE)');
    });
  });
});
