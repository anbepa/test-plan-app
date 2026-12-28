/** Reglas de búsqueda y de ramas que comparten Azure Repos y GitHub. */
import {
  cleanSearchTerms,
  exactFirst,
  linesByRepo,
  matchingLines,
  rankMatches,
  searchEveryRepo,
} from '../../../../../api/integrations/code-agent/_code-search';
import * as rules from '../../../../../api/integrations/code-agent/_hu-change-rules';

// Las pruebas pasan datos mínimos (sin todos los campos de Azure o GitHub).
const segmentFromClosestBase = rules.segmentFromClosestBase as (...args: unknown[]) => any;

describe('api/code-agent: reglas comunes de búsqueda', () => {
  it('limpia los términos y exige al menos uno de 2 caracteres', () => {
    expect(cleanSearchTerms([' Pago ', 'a', null, 'HU'])).toEqual(['pago', 'hu']);
    expect(cleanSearchTerms('Pago')).toEqual(['pago']);
    expect(cleanSearchTerms(Array(12).fill('abc')).length).toBe(8);
    expect(() => cleanSearchTerms(['a'])).toThrowError('Debes indicar al menos un término de búsqueda.');
  });

  it('devuelve hasta 3 líneas por archivo, con una de contexto', () => {
    const content = ['inicio', ' Pago uno ', 'medio', 'x', 'pago 2', 'pago 3', 'pago 4'].join('\n');
    expect(matchingLines(content, ['PAGO'])).toEqual([
      { line: 2, text: 'inicio ⏎ Pago uno ⏎ medio' },
      { line: 5, text: 'x ⏎ pago 2 ⏎ pago 3' },
      { line: 6, text: 'pago 2 ⏎ pago 3 ⏎ pago 4' },
    ]);
  });

  it('pone primero las líneas con la palabra completa y cuenta las de cada repo', () => {
    const row = (repo: string, line: number, text: string) => ({ repo, path: '/a.sql', line, text });
    const rows = [
      row('sql', 1, 'CREATE TABLE tbl_pago_detalle ('),
      row('sql', 2, 'UPDATE esq.tbl_pago SET x = 1'),
      row('back', 1, '@Table(name = "TBL_PAGO")'),
      row('sql', 2, 'UPDATE esq.tbl_pago SET x = 1'),
    ];
    expect(exactFirst(rows, 'tbl_pago').map((r) => r.line)).toEqual([2, 1, 2, 1]);
    expect(exactFirst(rows, 'a(b').length).toBe(4);
    expect(linesByRepo(rows)).toEqual([
      { repositoryName: 'sql', lines: 2 },
      { repositoryName: 'back', lines: 1 },
    ]);
  });

  it('un repo con muchas líneas no tapa a los demás', async () => {
    const lines: Record<string, number> = { sql: 9, pruebas: 1, back: 2 };
    const asked: string[][] = [];
    const search = async (repos: string[]) => {
      asked.push(repos);
      return repos.flatMap((repo) => Array.from({ length: lines[repo] }, () => ({ repo }))).slice(0, 4);
    };
    const all = await searchEveryRepo(['sql', 'pruebas', 'back'], 4, search);
    expect(asked).toEqual([
      ['sql', 'pruebas', 'back'],
      ['pruebas', 'back'],
    ]);
    expect(all.rows.map((r) => r.repo)).toEqual(['sql', 'sql', 'sql', 'sql', 'pruebas', 'back', 'back']);
    expect(all.capped).toBeTrue();
    // Sin llegar al tope basta una consulta.
    asked.length = 0;
    expect((await searchEveryRepo(['back'], 4, search)).capped).toBeFalse();
    expect(asked.length).toBe(1);
  });

  it('pone primero el código productivo y al final las pruebas', () => {
    const match = (path: string, line = 1) => ({ repositoryName: 'ms_uno', path, line });
    const ranked = rankMatches([
      match('/src/test/A.java'),
      match('/src/B.java', 2),
      match('/src/B.java'),
      match('/a.spec.ts'),
    ]);
    expect(ranked.map((item: { path: string; line: number }) => `${item.path}:${item.line}`)).toEqual([
      '/src/B.java:1',
      '/src/B.java:2',
      '/a.spec.ts:1',
      '/src/test/A.java:1',
    ]);
  });
});

describe('api/code-agent: commits propios de una rama', () => {
  const branch = { branch: 'feature/7743787' };
  const diff = (candidate: string, aheadCount: number) => ({
    candidate,
    diff: { aheadCount, commonCommit: `base-${candidate}` },
  });
  const files = [{ path: '/a.ts' }];

  it('usa la base con menos commits por delante', () => {
    const segment = segmentFromClosestBase(branch, 'tip', [diff('trunk', 40), diff('current', 2)], () => files);
    expect(segment).toEqual(
      jasmine.objectContaining({
        baseBranch: 'current',
        baseCommit: 'base-current',
        targetCommit: 'tip',
        files,
        comment: '2 commit(s) sin PR frente a current',
      }),
    );
  });

  it('explica por qué no hay nada que analizar', () => {
    const reason = (diffs: unknown[], found: unknown[] = files) =>
      segmentFromClosestBase(branch, 'tip', diffs, () => found).empty;
    expect(reason([])).toBe('no se encontró rama base para comparar');
    expect(reason([diff('trunk', 0)])).toBe('sin commits propios frente a trunk');
    expect(reason([diff('trunk', 1)], [])).toBe('sin cambios de archivos frente a trunk');
  });
});
