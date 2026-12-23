import { buildSyncPreview, type SyncExecCaseLike, type SyncPlanCaseLike } from './execution-plan-sync';

const run = (id: string, dbId: string | undefined, title: string, steps = ['A']): SyncExecCaseLike => ({
  testCaseId: id,
  dbId,
  title,
  steps: steps.map((accion) => ({ accion })),
});
const plan = (id: string, title: string, steps = ['A']): SyncPlanCaseLike => ({
  id,
  title,
  test_case_steps: steps.map((action, i) => ({ step_number: i + 1, action })),
});

describe('Sincronizar la ejecución con el plan', () => {
  it('si el plan se guardó de nuevo y cambió los ids, reconoce los casos por título y no los duplica', () => {
    const preview = buildSyncPreview(
      { testCases: [run('t1', 'viejo-1', 'Consulta válida'), run('t2', 'viejo-2', 'Documento vacío', ['A', 'B'])] },
      [plan('nuevo-1', 'Consulta válida'), plan('nuevo-2', 'Documento  Vacío'), plan('nuevo-3', 'Otro')],
    );
    expect(preview.unchangedCount).toBe(1);
    expect(preview.notInExecutionCount).toBe(1);
    expect(preview.changes.map((c) => [c.kind, c.planCaseId])).toEqual([['update', 'nuevo-2']]);
  });

  it('el id manda sobre el título, y un caso agregado en la ejecución se crea', () => {
    const preview = buildSyncPreview(
      { testCases: [run('t1', 'p2', 'Mismo título'), run('t2', undefined, 'Agregado en la ejecución')] },
      [plan('p1', 'Mismo título'), plan('p2', 'Título anterior')],
    );
    expect(preview.changes.map((c) => [c.kind, c.planCaseId ?? null])).toEqual([
      ['update', 'p2'],
      ['create', null],
    ]);
    expect(preview.notInExecutionCount).toBe(1);
  });
});
