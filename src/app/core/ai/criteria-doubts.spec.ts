import { applyDoubtsToScenarios, doubtsOfCriteria } from './criteria-doubts';

describe('criteria-doubts', () => {
  it('la duda del criterio llega a las precondiciones del escenario que lo cubre, sin repetirse', () => {
    const groups: any = [
      {
        title: '',
        criteria: [
          { id: 'CA-01', text: 'a', options: [], note: '' },
          { id: 'CA-02', text: 'b', options: [], note: '¿Cuál es el estado final?' },
        ],
        summaries: [],
      },
    ];
    const doubts = doubtsOfCriteria(groups);
    expect(doubts).toEqual([{ id: 'CA-02', question: '¿Cuál es el estado final?' }]);
    const mk = (covered: string[]) => ({ preconditions: 'Usuario con acceso.', coveredCriteria: covered });
    const out = applyDoubtsToScenarios(doubts, [mk(['CA-01']), mk(['CA-02'])]);
    expect(out[0].preconditions).toBe('Usuario con acceso.');
    expect(out[1].preconditions).toBe(
      'Usuario con acceso. Pendiente de confirmar con el área funcional: cuál es el estado final.',
    );
    expect(applyDoubtsToScenarios(doubts, out)[1].preconditions).toBe(out[1].preconditions);
  });
});
