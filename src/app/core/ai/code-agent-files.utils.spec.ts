import {
  buildBranchChangesSummary,
  buildTreeSummary,
  extractKeywords,
  mapLimit,
  normalizePath,
  normalizePrefix,
  parseArgs,
  pickDiffCandidates,
  quotedTexts,
  rankFiles,
  readsByRepo,
  resolveAppScope,
  resolveWorkspace,
  splitRepoPaths,
  treesFor,
} from './code-agent-files.utils';
import type { RepoTree, ToolArgs, Workspace } from './code-agent-types';

const workspace = (name: string) => ({ name, ref: { project: 'p', repositoryId: name } }) as Workspace;

describe('readsByRepo', () => {
  it('separa las lecturas por repo: el de cada archivo, el de la ruta o el general', () => {
    const files = [
      { repo: 'APP_Front', path: '/a.html', start_line: 3 },
      { path: 'APP_Front:/a.ts' },
      { path: '/B.java' },
    ];
    expect(readsByRepo({ repo: 'APP_ms', files })).toEqual([
      {
        repo: 'APP_Front',
        files: [{ repo: 'APP_Front', path: '/a.html', start_line: 3 }, { path: '/a.ts' }],
      },
      { repo: 'APP_ms', files: [{ path: '/B.java' }] },
    ]);
  });

  it('sin repo o sin archivos deja la petición como llegó', () => {
    expect(readsByRepo({ files: [{ path: '/a.ts' }] })).toEqual([{ files: [{ path: '/a.ts' }] }]);
    expect(readsByRepo({})).toEqual([{}]);
  });
});

describe('code-agent-files.utils', () => {
  it('toma de los criterios los textos entre comillas, primero las frases y sin repetir', () => {
    const criteria =
      '- **CA-01** Menú “Consulta” con la opción "Ver motivo de rechazo"\n- **CA-02** «ver motivo de rechazo» y botón “Sí”; “Anular mantenimiento”';
    expect(quotedTexts(criteria, 2)).toEqual(['ver motivo de rechazo', 'Anular mantenimiento']);
    expect(quotedTexts(criteria, 8)).toEqual(['ver motivo de rechazo', 'Anular mantenimiento', 'Consulta']);
    expect(quotedTexts('sin comillas', 8)).toEqual([]);
  });

  it('elige los diffs a descargar repartidos por capa y completa con los siguientes', () => {
    const back = { layer: 'back' as const, skip: false };
    const front = { layer: 'front' as const, skip: false };
    const items = [back, back, back, { ...back, skip: true }, front];
    expect([...pickDiffCandidates(items, 4)]).toEqual([0, 1, 4, 2]);
    expect(pickDiffCandidates(items, 60).size).toBe(4);
    expect(pickDiffCandidates([], 60).size).toBe(0);
  });

  it('normaliza rutas y prefijos', () => {
    expect(normalizePath('REPO:/Src/App.ts')).toBe('/src/app.ts');
    expect(normalizePath('src/App.ts')).toBe('/src/app.ts');
    expect(normalizePrefix('/')).toBe('');
    expect(normalizePrefix('Src/')).toBe('/src/');
  });

  it('extrae palabras clave sin tildes, cortas ni números', () => {
    expect(extractKeywords('Conciliación de conciliación 12345 pagos el')).toEqual(['conciliacion', 'pagos']);
  });

  it('ordena primero los archivos afines a las palabras clave', () => {
    expect(rankFiles(['/a/otro.txt', '/a/pagos.service.ts', '/pagos/x.txt'], ['pagos'])).toEqual([
      '/a/pagos.service.ts',
      '/pagos/x.txt',
      '/a/otro.txt',
    ]);
  });

  it('resume carpetas y archivos del árbol', () => {
    const summary = buildTreeSummary(['/src/a.ts', '/src/b.ts'], true, true);
    expect(summary).toContain('Carpetas principales (2 archivos, árbol truncado):');
    expect(summary).toContain('/src/a.ts\n/src/b.ts');
  });

  it('explica cuando no hay comparación o no hay cambios en la rama', () => {
    expect(buildBranchChangesSummary(null, 'trunk', [])).toContain('sin comparación con rama base');
    expect(buildBranchChangesSummary({ changes: [] } as never, 'trunk', [])).toContain('ninguno de código');
  });

  it('elige el árbol y el espacio de trabajo por repo, o el valor por defecto', () => {
    const trees = [{ name: 'A' }, { name: 'B' }] as RepoTree[];
    expect(treesFor(trees, 'b')).toEqual([trees[1]]);
    expect(treesFor(trees, 'zzz')).toBe(trees);
    const list = [workspace('A'), workspace('B')];
    expect(resolveWorkspace(list, 'b')).toBe(list[1]);
    expect(resolveWorkspace(list, '')).toBe(list[0]);
    expect(resolveWorkspace([], 'A')).toBeUndefined();
  });

  it('quita el prefijo del repo de las rutas y lo devuelve', () => {
    const args: ToolArgs = { path: 'B:/src/a.ts', files: [{ path: 'B:/src/b.ts' }] };
    expect(splitRepoPaths(args, [workspace('A'), workspace('B')])).toBe('B');
    expect(args.path).toBe('/src/a.ts');
    expect(args.files).toEqual([{ path: '/src/b.ts' }]);
  });

  it('interpreta los argumentos y tolera un JSON inválido', () => {
    expect(parseArgs('{"path":"/a"}')).toEqual({ path: '/a' });
    expect(parseArgs('{mal')).toEqual({});
  });

  it('limita la concurrencia y conserva el orden', async () => {
    let active = 0;
    let peak = 0;
    const result = await mapLimit([1, 2, 3, 4], 2, async (n) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return n * 10;
    });
    expect(result).toEqual([10, 20, 30, 40]);
    expect(peak).toBe(2);
  });

  it('no arma alcance del aplicativo sin nombres de repo', () => {
    expect(resolveAppScope({ project: 'p', repositoryId: 'r' }, [])).toBeNull();
  });
});
