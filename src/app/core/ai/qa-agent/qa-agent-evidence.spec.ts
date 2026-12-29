import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { QA_AGENT_PROMPTS } from '../../config/qa-agent-prompts.config';
import type { ToolCall } from '../code-agent-runner';
import type { HuCodeAccess } from '../hu-agent-runner';
import { answerObjection, runCall, uncheckedSources } from './qa-agent-calls';
import type { QaAgentGraphState, QaAgentRunContext } from './qa-agent-state';
import { isBroadQuestion, routeByKeywords } from './qa-agent-tools';

const call = (name: string, args: object = {}): ToolCall => ({
  id: name,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

function scope(access: Partial<HuCodeAccess> | Error, over: Partial<QaAgentGraphState> = {}) {
  const openCode = jasmine.createSpy('openCode').and.callFake(async () => {
    if (access instanceof Error) throw access;
    return { label: 'repo', runTool: async () => 'contenido', ...access };
  });
  const state = { domains: ['codigo'], workItemId: 7, stats: { toolCalls: 0 }, messages: [], ...over };
  return {
    openCode,
    scope: {
      state: state as unknown as QaAgentGraphState,
      ctx: {
        openCode,
        code: new Map(),
        question: '',
        failures: { count: 0, calls: new Map() },
        invalidWrites: new Map(),
      } as unknown as QaAgentRunContext,
      emit: () => undefined,
    },
  };
}

describe('Agente QA · cambios de código de la HU', () => {
  const changes = () => 'CAMBIOS DE CÓDIGO DE LA HU 7: 7 PR(s)';

  it('hu_changes entrega los PRs y archivos, y vuelve a la versión de la HU', async () => {
    const { scope: s, openCode } = scope({ changes }, { codeRepo: 'otro_repo' });
    const outcome = await runCall(call('hu_changes'), s);
    expect(openCode).toHaveBeenCalledOnceWith(7);
    expect(outcome.result).toContain('7 PR(s)');
    expect(outcome.update).toEqual({ codeRepo: undefined, workItemId: 7 });
  });

  it('la primera lectura de código lleva los cambios; las siguientes no los repiten', async () => {
    const { scope: s } = scope({ changes });
    expect((await runCall(call('search_code'), s)).result).toContain('CAMBIOS DE CÓDIGO');
    expect((await runCall(call('read_files'), s)).result).toBe('contenido');
  });

  it('buscar en todo el aplicativo no necesita un repo ni abre el código de la HU', async () => {
    const { scope: s, openCode } = scope({}, { workItemId: undefined });
    const read = () => runCall(call('read_files', { files: [{ path: 'repo_a:/src/x.ts' }] }), s);
    expect((await read()).result).toContain('No hay código abierto');
    expect((await runCall(call('search_app', { terms: ['tbl_x'] }), s)).result).toBe('contenido');
    // Lo que mostró la búsqueda se lee sin abrir ese repo; lo demás sí pide uno.
    expect((await read()).result).toBe('contenido');
    expect((await runCall(call('search_code', { query: 'x' }), s)).result).toContain('No hay código abierto');
    expect(openCode).toHaveBeenCalledOnceWith('*');
    const withHu = scope({ changes });
    await runCall(call('search_app', { terms: ['tbl_x'] }), withHu.scope);
    expect(withHu.openCode).toHaveBeenCalledOnceWith('*');
  });

  it('una HU sin código vinculado lo dice; otro error no se confunde con eso', async () => {
    const none = scope(new Error('La HU no tiene PRs/commits vinculados. Selecciona repositorio.'));
    expect((await runCall(call('hu_changes'), none.scope)).result).toContain('no tiene PRs, commits ni ramas');
    const token = scope(new Error('Token vencido'));
    expect((await runCall(call('hu_changes'), token.scope)).result).toContain('Token vencido');
  });

  it('sin HU en la conversación pide el id', async () => {
    const { scope: s, openCode } = scope({ changes }, { workItemId: undefined });
    expect((await runCall(call('hu_changes'), s)).result).toContain('Falta el id');
    expect(openCode).not.toHaveBeenCalled();
  });
});

describe('Agente QA · conclusiones con todas las fuentes', () => {
  const question = '¿Qué me falta por probar de la HU 7952558 y qué riesgo tiene salir a producción hoy?';
  const used = (...names: string[]) =>
    new AIMessage({ content: '', tool_calls: names.map((name) => ({ name, args: {}, id: name })) });

  it('una pregunta amplia activa Azure, planes, ejecuciones y código', () => {
    expect(routeByKeywords(question)).toEqual(['azure', 'plan', 'ejecucion', 'codigo']);
    expect(isBroadQuestion('¿La HU 1 está lista para producción?')).toBeTrue();
    expect(isBroadQuestion('Sube la matriz de riesgos de la HU')).toBeFalse();
    expect(isBroadQuestion('¿Quién creó la HU 7952558?')).toBeFalse();
    expect(isBroadQuestion('Dame el avance de la ejecución de la HU 1: qué pasó, qué falló y qué falta')).toBeFalse();
    expect(isBroadQuestion('propón el escenario que falta con pasos y resultado esperado')).toBeFalse();
    expect(isBroadQuestion('¿que falta en la HU 1?')).toBeTrue();
    expect(isBroadQuestion('dame las pruebas que faltan por ejecutar de la HU 1')).toBeTrue();
    expect(isBroadQuestion('¿Cómo quedó la ejecución de la HU 1 y qué falta para salir a producción?')).toBeTrue();
  });

  it('devuelve una vez la conclusión si faltan fuentes por consultar', () => {
    const ctx = { question, openCode: null } as unknown as QaAgentRunContext;
    const partial = [new HumanMessage(question), used('get_work_item')];
    const objection = answerObjection('Riesgo medio', { messages: partial, workItemId: 7 }, ctx);
    expect(objection).toContain('planes de la app');
    expect(objection).toContain('ejecuciones');
    const nudged = [...partial, new HumanMessage(objection!)];
    expect(answerObjection('Riesgo medio', { messages: nudged, workItemId: 7 }, ctx)).toBeNull();
    expect(objection!.startsWith(QA_AGENT_PROMPTS.CHECK_SOURCES_MARK)).toBeTrue();
  });

  it('no objeta con todo consultado ni cuando no hay una HU', () => {
    const all = [used('get_work_item', 'read_plan_scenarios'), used('list_test_runs', 'hu_changes')];
    expect(uncheckedSources(all, true)).toEqual([]);
    expect(uncheckedSources(all.slice(0, 1), true).length).toBe(2);
    const ctx = { question, openCode: null } as unknown as QaAgentRunContext;
    expect(answerObjection('¿Cuál HU?', { messages: [], workItemId: undefined }, ctx)).toBeNull();
  });
});

describe('Agente de QA · repositorios de Azure', () => {
  it('un repo que el usuario dice que es de Azure lleva las herramientas de Azure Repos', () => {
    expect(routeByKeywords('Lee el README del repositorio AB1234_FRONT de Azure')).toEqual([
      'pipelines',
      'codigo',
      'azure',
    ]);
    expect(routeByKeywords('En el repositorio de Azure AB1234_FRONT mira el pom')).toContain('pipelines');
    expect(routeByKeywords('Abre el repositorio AB1234_FRONT')).toEqual(['codigo']);
  });
});
