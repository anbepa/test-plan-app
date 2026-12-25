import { cleanRepoName, describeCommits, mentionedRepo, pickRepo } from './code-repo';

const repo = (name: string) => ({ id: name, name, defaultBranch: 'main', projectId: 'org' });
const repos = ['NU0139001_SAF_ms_maintenance', 'NU0139001_SAF_ms_users', 'NU0139001_SAF_MR_Test'].map(repo);

describe('code-repo', () => {
  it('limpia URL, owner/repo y .git', () => {
    expect(cleanRepoName('https://github.com/org/NU0139001_SAF_ms_users/tree/main')).toBe('NU0139001_SAF_ms_users');
    expect(cleanRepoName('org/NU0139001_SAF_ms_users.git')).toBe('NU0139001_SAF_ms_users');
  });

  it('elige por nombre exacto (sin importar mayúsculas), parte única o palabras', () => {
    expect(pickRepo('nu0139001_saf_ms_maintenance', repos).repo?.name).toBe('NU0139001_SAF_ms_maintenance');
    expect(pickRepo('ms_users', repos).repo?.name).toBe('NU0139001_SAF_ms_users');
    expect(pickRepo('maintenance ms', repos).repo?.name).toBe('NU0139001_SAF_ms_maintenance');
  });

  it('ambiguo o vacío: sin repo y con candidatos', () => {
    const pick = pickRepo('NU0139001_SAF_ms', repos);
    expect(pick.repo).toBeNull();
    expect(pick.candidates.length).toBe(2);
    expect(pickRepo('', repos).candidates.length).toBe(3);
    expect(pickRepo('inexistente', repos)).toEqual({ repo: null, candidates: [] });
  });

  it('el plural en español también encuentra el nombre en singular', () => {
    const own = ['app_ms_report', 'app_ms_users'].map(repo);
    expect(pickRepo('reportes', own).repo?.name).toBe('app_ms_report');
    expect(pickRepo('reportes', [...own, repo('servidor_reportes')]).repo?.name).toBe('servidor_reportes');
  });

  it('el historial va en una tabla con la fecha local', () => {
    const text = describeCommits('app', 'main', [
      { id: 'a1', author: 'Ana', date: '2026-12-10T15:00:00Z', message: 'fix: a | b' },
    ]);
    expect(text).toMatch(/\| 2026-12-\d\d \d\d:\d\d \| Ana \| a1 \| fix: a \/ b \|/);
    expect(describeCommits('app', 'main', [])).toContain('no tiene commits');
  });

  it('detecta el repo nombrado en el pedido, también dentro de una URL', () => {
    expect(mentionedRepo('Prueba el repo NU0139001_SAF_ms_maintenance que está en git')).toBe(
      'NU0139001_SAF_ms_maintenance',
    );
    expect(mentionedRepo('https://github.com/org/NU0139001_SAF_ms_users')).toBe('NU0139001_SAF_ms_users');
    expect(mentionedRepo('revisa la HU 7952558 y la tabla schsaf.tbl_e2e_data')).toBeUndefined();
  });
});
