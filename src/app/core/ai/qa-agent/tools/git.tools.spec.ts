import { executeTool } from '../../agent-kit/tool-definition';
import type { QaAzureWriter, QaToolContext } from '../qa-agent.models';
import { commitChanges, createBranch, createPullRequest } from './git.tools';

function context() {
  const azureWrite = jasmine.createSpyObj<QaAzureWriter>('azureWrite', [
    'createBranch',
    'pushChanges',
    'createPullRequest',
  ]);
  const refs: Record<string, string> = { trunk: 'abcdef1234', 'feature/1': '1234567890' };
  const apiGet = jasmine.createSpy('apiGet').and.callFake(async (route: string) => {
    const branch = decodeURIComponent(route).split('filter=heads/')[1];
    if (!branch) return { name: 'repo-front', defaultBranch: 'refs/heads/trunk' };
    return { value: refs[branch] ? [{ name: `refs/heads/${branch}`, objectId: refs[branch] }] : [] };
  });
  return { ctx: { azureWrite, azure: { apiGet } } as unknown as QaToolContext, azureWrite, apiGet };
}

const base = { project: 'Proyecto', repository: 'repo-front' };

describe('Agente de QA · Git (fase 7)', () => {
  it('las tres herramientas son peligrosas (doble confirmación)', () => {
    expect([createBranch.kind, commitChanges.kind, createPullRequest.kind]).toEqual(['danger', 'danger', 'danger']);
  });

  it('create_branch solo acepta ramas feature/*', async () => {
    const { ctx, azureWrite } = context();
    for (const name of ['main', 'master', 'develop', 'trunk', 'feature/', 'feature/../main', 'release/1.0']) {
      const result = await executeTool(createBranch, { ...base, name }, ctx);
      expect(result.ok).withContext(name).toBeFalse();
    }
    expect(azureWrite.createBranch).not.toHaveBeenCalled();
    azureWrite.createBranch.and.resolveTo({ branch: 'feature/123_fix', from: 'trunk', commit: 'abcdef1234567890' });
    const ok = await executeTool(createBranch, { ...base, name: 'refs/heads/feature/123_fix', from: 'trunk' }, ctx);
    expect(azureWrite.createBranch).toHaveBeenCalledWith(jasmine.objectContaining({ name: 'feature/123_fix' }));
    expect(ok.ok && ok.data).toContain('abcdef12');
  });

  it('la tarjeta solo sale si el repo se puede usar: rama base real y rama nueva libre', async () => {
    const { ctx, apiGet } = context();
    const branch = (name: string, from?: string) => createBranch.preview!({ ...base, name, from } as never, ctx);
    expect(await branch('feature/2_x')).toEqual([{ label: 'Sale de', value: 'trunk · último commit abcdef12' }]);
    await expectAsync(branch('feature/1')).toBeRejectedWithError(/ya existe/);
    await expectAsync(branch('feature/2_x', 'otra')).toBeRejectedWithError(/No existe la rama base otra/);
    const pr = (source: string) => createPullRequest.preview!({ ...base, source, title: 'Fix' } as never, ctx);
    expect(await pr('feature/1')).toEqual([{ label: 'Último commit de la rama', value: '12345678' }]);
    await expectAsync(pr('feature/9')).toBeRejectedWithError(/No existe la rama feature\/9/);
    apiGet.and.rejectWith(new Error('El repositorio está deshabilitado en Azure Repos'));
    await expectAsync(branch('feature/2_x')).toBeRejectedWithError(/deshabilitado/);
  });

  it('commit_changes no escribe en main y muestra la lista de archivos', async () => {
    const { ctx, azureWrite } = context();
    const changes = [
      { path: '/azure-pipelines.yml', change_type: 'edit' as const, content: 'a\nb' },
      { path: '/old.txt', change_type: 'delete' as const },
    ];
    const denied = await executeTool(commitChanges, { ...base, branch: 'main', message: 'fix', changes }, ctx);
    expect(denied.ok).toBeFalse();
    const preview = await commitChanges.preview!(
      { ...base, branch: 'feature/1', message: 'fix', changes } as never,
      ctx,
    );
    expect(preview[0].value).toBe('~ cambia /azure-pipelines.yml (2 líneas)\n− borra /old.txt');
    azureWrite.pushChanges.and.resolveTo({ branch: 'feature/1', commit: '1234567890', files: 2 });
    await executeTool(commitChanges, { ...base, branch: 'feature/1', message: 'fix', changes }, ctx);
    expect(azureWrite.pushChanges.calls.mostRecent().args[0].changes).toEqual([
      { path: '/azure-pipelines.yml', changeType: 'edit', content: 'a\nb' },
      { path: '/old.txt', changeType: 'delete' },
    ]);
  });

  it('commit_changes exige el contenido de los archivos nuevos o cambiados', async () => {
    const { ctx, azureWrite } = context();
    const result = await executeTool(
      commitChanges,
      { ...base, branch: 'feature/1', message: 'fix', changes: [{ path: '/a.yml', change_type: 'add' }] },
      ctx,
    );
    expect(result.ok).toBeFalse();
    expect(azureWrite.pushChanges).not.toHaveBeenCalled();
  });

  it('create_pull_request sale de feature/* y es borrador por defecto', async () => {
    const { ctx, azureWrite } = context();
    expect((await executeTool(createPullRequest, { ...base, source: 'develop', title: 'Fix' }, ctx)).ok).toBeFalse();
    azureWrite.createPullRequest.and.resolveTo({ id: 9, source: 'feature/1', target: 'trunk', draft: true });
    const result = await executeTool(createPullRequest, { ...base, source: 'feature/1', title: 'Fix pipeline' }, ctx);
    expect(azureWrite.createPullRequest).toHaveBeenCalledWith(jasmine.objectContaining({ draft: true }));
    expect(result.ok && result.data).toContain('en borrador');
  });
});
