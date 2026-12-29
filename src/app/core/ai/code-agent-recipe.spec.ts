import type { CodeExplorationInput } from '@domain/models/code-agent.model';
import { buildDataRecipe } from './code-agent-recipe';
import type { ChatMessage, CodeAgentGateway } from './code-agent-types';

type Call = [name: string, args: object];

const FLOW = '## Flujo de ejecución\nEl usuario aprueba el mantenimiento.';
const LINE = '- Dato: factura | Origen: pantalla | Cómo crearlo: cargar el archivo';

/** Corre la receta con respuestas escritas a mano: un arreglo de llamadas por paso. */
function setup(steps: Call[][]) {
  const sent: ChatMessage[][] = [];
  const gateway = {
    searchApp: async () => ({ matches: [], totalCount: 0 }),
    llm: async (messages: ChatMessage[]) => {
      sent.push([...messages]);
      const tool_calls = steps[sent.length - 1].map(([name, args], i) => ({
        id: `${sent.length}-${i}`,
        type: 'function' as const,
        function: { name, arguments: JSON.stringify(args) },
      }));
      return { message: { role: 'assistant', content: '', tool_calls } };
    },
  } as unknown as CodeAgentGateway;
  const readFile = jasmine.createSpy('readFile').and.resolveTo('=== archivo ===');
  const searchApp = jasmine.createSpy('searchApp').and.resolveTo({
    matches: [{ repositoryName: 'APP_ms', path: '/a.java', line: 3, text: 'insert' }],
    limitedTerms: [],
    totalCount: 1,
  });
  const stats = { llmCalls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, durationMs: 0 };
  const run = (knownFiles: string[] = []) =>
    buildDataRecipe(
      { gateway, scope: { projectId: 'P', repoPrefixes: ['APP_'] }, searchApp, readFile, knownFiles },
      FLOW,
      { description: 'HU' } as CodeExplorationInput,
      () => undefined,
      () => false,
      stats,
    );
  return { run, sent, readFile, searchApp };
}

describe('Contexto técnico · receta de datos', () => {
  it('recibe los archivos ya revisados y los lee sin buscarlos', async () => {
    const { run, sent, readFile, searchApp } = setup([
      [['read_app_file', { repo: 'APP_ms', path: '/pago/PagoUseCase.java', start_line: 10, end_line: 900 }]],
      [['finish_recipe', { recipe: LINE }]],
    ]);
    expect(await run(['APP_ms:/pago/PagoUseCase.java'])).toBe(LINE);
    expect(sent[0][1].content).toContain('- APP_ms:/pago/PagoUseCase.java');
    expect(readFile).toHaveBeenCalledOnceWith('APP_ms', '/pago/PagoUseCase.java', 10, 210);
    expect(searchApp).not.toHaveBeenCalled();
  });

  it('en un paso con varias llamadas responde a cada una y no repite términos ya buscados', async () => {
    const { run, sent, searchApp } = setup([
      [
        ['search_app', { terms: ['tbl_pago', 'tbl_factura'] }],
        ['search_app', { terms: ['TBL_PAGO'] }],
      ],
      [['finish_recipe', { recipe: LINE }]],
    ]);
    await run();
    expect(searchApp).toHaveBeenCalledTimes(1);
    const [first, second] = sent[1].slice(-2);
    expect(first).toEqual(jasmine.objectContaining({ tool_call_id: '1-0', content: 'APP_ms:/a.java:3: insert' }));
    expect(second.content).toContain('ya se buscaron');
  });

  it('una receta vacía se pide de nuevo; un fallo de lectura no detiene nada', async () => {
    const { run, sent, readFile } = setup([
      [
        ['finish_recipe', { recipe: 'no sé' }],
        ['read_app_file', { repo: 'APP_ms', path: '/b.java' }],
      ],
      [['finish_recipe', { recipe: LINE }]],
    ]);
    readFile.and.rejectWith(new Error('sin red'));
    expect(await run()).toBe(LINE);
    expect(sent[1].at(-2)?.content).toContain('llegó vacía');
    expect(sent[1].at(-1)?.content).toContain('ERROR al ejecutar read_app_file: sin red');
  });
});
