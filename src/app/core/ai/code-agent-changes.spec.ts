import { describeChanges } from './code-agent-changes';
import { CodeAgentRunner, type CodeAgentGateway, type Workspace } from './code-agent-runner';

const file = (path: string) => ({ path, changeType: 'edit', baseCommit: 'a', targetCommit: 'b' });

function workspace(name: string, paths: string[], over: Partial<Workspace['group']> = {}): Workspace {
  const files = paths.map(file);
  return {
    name,
    ref: { project: 'org', repositoryId: name, commit: 'c1' },
    files,
    group: {
      kind: 'pr',
      projectId: 'org',
      repositoryId: name,
      repositoryName: name,
      targetBranch: 'release/current',
      sourceBranches: [],
      prs: [
        {
          id: 12,
          title: 'Reporte de error',
          status: 'completed',
          sourceBranch: 'f/1',
          targetBranch: 'release/current',
        },
      ],
      commits: [],
      lastDate: null,
      lastCommit: 'c1',
      files,
      alsoMergedInto: [],
      ...over,
    },
  };
}

describe('Cambios de la HU para el modelo', () => {
  it('dice repos, PRs con estado y destino, archivos (código antes que pruebas) y lo no incluido', () => {
    const text = describeChanges(
      7,
      [
        workspace('ms_report', ['/src/test/ReporteTest.java', '/src/main/Reporte.java']),
        workspace('MR_Test', ['/a.feature'], { kind: 'branch', prs: [], targetBranch: 'rama feature/7' }),
      ],
      ['PR 9 de ms_x: promoción entre ramas'],
    );
    expect(text).toContain('CAMBIOS DE CÓDIGO DE LA HU 7: 1 PR(s) y 3 archivo(s)');
    expect(text).toContain('PR 12 «Reporte de error» (completed): f/1 → release/current');
    expect(text).toContain('rama SIN PR (no integrada)');
    expect(text).toContain('PR 9 de ms_x: promoción entre ramas');
    expect(text.indexOf('Reporte.java')).toBeLessThan(text.indexOf('ReporteTest.java'));
  });

  it('dice si los cambios ya llegaron a la rama principal', () => {
    const text = (defaultBranch?: { name: string; included: boolean }) =>
      describeChanges(7, [workspace('r', ['/a.java'], { defaultBranch })]);
    expect(text({ name: 'trunk', included: false })).toContain('Rama principal («trunk»): NO tiene');
    expect(text({ name: 'trunk', included: true })).toContain('Rama principal («trunk»): SÍ tiene');
    expect(text()).toContain('no se pudo comprobar');
  });

  it('recorta listas largas diciendo cuántos faltan y filtra por repo y ruta', () => {
    const many = Array.from({ length: 50 }, (_, i) => `/src/pantalla${i}.ts`);
    const spaces = [workspace('Front', [...many, '/src/descarga.ts']), workspace('ms_report', ['/r.java'])];
    expect(describeChanges(7, spaces, [], { maxFiles: 10 })).toContain('…y 41 archivo(s) más');
    const filtered = describeChanges(7, spaces, [], { repo: 'front', contains: 'DESCARGA' });
    expect(filtered).toContain('Archivos con «DESCARGA»: 1 de 51');
    expect(filtered).not.toContain('r.java');
    expect(describeChanges(7, spaces, [], { repo: 'otro' })).toContain('Repositorios que sí cambió: Front, ms_report');
  });

  it('con preloadDiffs: false abre el código sin bajar los diffs y conserva los cambios', async () => {
    const group = workspace('ms_report', ['/r.java', '/s.java']).group;
    const getFileDiff = jasmine
      .createSpy('getFileDiff')
      .and.resolveTo({ path: '/r.java', diff: '+a', added: 1, removed: 0 });
    const gateway = {
      getWorkItemChanges: async () => ({
        workItemId: 7,
        groups: [group],
        omitted: [{ repositoryName: 'x', prId: 9, title: 'Promo', reason: 'promoción' }],
      }),
      getTree: async () => ({ files: ['/r.java', '/s.java'], truncated: false }),
      getFileDiff,
    } as unknown as CodeAgentGateway;
    const input = {
      mode: 'code' as const,
      target: null,
      workItemId: 7,
      description: '',
      acceptanceCriteria: '',
      userRequest: '',
    };
    const session = await new CodeAgentRunner(gateway).openSession(input, () => undefined, { preloadDiffs: false });
    expect(getFileDiff).not.toHaveBeenCalled();
    expect(session.workspaces[0].files.length).toBe(2);
    expect(session.changeNotes).toEqual(['PR 9 de x «Promo»: promoción']);
    await new CodeAgentRunner(gateway).openSession(input, () => undefined);
    expect(getFileDiff).toHaveBeenCalledTimes(2);
  });
});
