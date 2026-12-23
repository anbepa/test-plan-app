import { CodeAgentGateway, CodeAgentRunner, CodeSession } from './code-agent-runner';

/** Repo simulado: 1000 archivos; el término solo aparece en uno de nombre poco afín. */
function setup(hitPath: string | null, appHit = false) {
  const files = Array.from({ length: 1000 }, (_, i) => `src/app/modulo${i}/archivo${i}.ts`);
  const searchedPaths: string[] = [];
  const gateway: Partial<CodeAgentGateway> = {
    searchLimits: () => null,
    search: async (_ref, terms, paths) => {
      searchedPaths.push(...paths);
      const matches =
        hitPath && paths.includes(hitPath)
          ? [{ path: hitPath, line: 42, text: `post('/commission_change/create') // ${terms[0]}` }]
          : [];
      return { searchedFiles: paths.length, matches };
    },
    searchApp: jasmine.createSpy('searchApp').and.callFake(async () => ({
      totalCount: appHit ? 1 : 0,
      matches: appHit
        ? [{ repositoryName: 'APP_Front', path: 'src/massive.service.ts', line: 90, text: 'commission_change/create' }]
        : [],
    })),
  };
  const ref = { project: 'P', repositoryId: 'R', branch: 'feature/x' };
  const session: CodeSession = {
    primaryRef: ref,
    workspaces: [],
    branchDiff: null,
    treeFiles: files,
    treeTruncated: false,
    repoTrees: [{ name: 'APP_ms', ref, files }],
    rankedFiles: files,
    changeNotes: [],
    changesBlock: '',
    repoLabel: 'APP_ms',
    source: 'azure' as any,
    versionKey: 'v',
    appScope: { projectId: 'P', repoPrefixes: ['APP_'] },
  };
  const runner = new CodeAgentRunner(gateway as CodeAgentGateway);
  const events: string[] = [];
  const search = (terms: string[]) =>
    runner.runTool(session, 'search_code', { terms }, new Set(), (e: any) => events.push(e.message));
  return { runner, search, searchedPaths, gateway, events };
}

describe('CodeAgentRunner · búsqueda ampliada (agente de la HU)', () => {
  it('sin búsqueda ampliada (generador) solo revisa los 150 más afines', async () => {
    const { search, searchedPaths } = setup('src/app/modulo700/archivo700.ts');
    const result = await search(['commission_change']);
    expect(searchedPaths.length).toBe(150);
    expect(result).toContain('Sin coincidencias');
    expect(result).toContain('PARCIAL');
  });

  it('con búsqueda ampliada sigue por tandas hasta encontrar el archivo', async () => {
    const { runner, search, searchedPaths, events } = setup('src/app/modulo700/archivo700.ts');
    runner.searchOptions = { thorough: true, maxFiles: 900, fallbackToApp: true };
    const result = await search(['commission_change']);
    expect(result).toContain('archivo700.ts:42');
    expect(searchedPaths.length).toBeGreaterThan(700);
    expect(searchedPaths.length).toBeLessThanOrEqual(900);
    expect(events.some((e) => e.includes('Ampliando'))).toBeTrue();
  });

  it('se detiene en el tope y, sin resultados, consulta el índice del aplicativo', async () => {
    const { runner, search, searchedPaths, gateway } = setup(null, true);
    runner.searchOptions = { thorough: true, maxFiles: 600, fallbackToApp: true };
    const result = await search(['commission_change']);
    expect(searchedPaths.length).toBe(600);
    expect(gateway.searchApp).toHaveBeenCalledTimes(1);
    expect(result).toContain('índice del aplicativo');
    expect(result).toContain('APP_Front:src/massive.service.ts:90');
  });

  it('si encuentra en la primera tanda no amplía ni consulta el aplicativo', async () => {
    const { runner, search, searchedPaths, gateway } = setup('src/app/modulo1/archivo1.ts');
    runner.searchOptions = { thorough: true, maxFiles: 900, fallbackToApp: true };
    await search(['archivo1']);
    expect(searchedPaths.length).toBe(150);
    expect(gateway.searchApp).not.toHaveBeenCalled();
  });
});
