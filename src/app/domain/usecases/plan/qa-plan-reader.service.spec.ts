import type { DbTestPlanWithRelations } from '@domain/models/database.model';
import { toDetail, toSummary } from './qa-plan-reader.service';

describe('QaPlanReaderService · mapeo', () => {
  it('resume un plan del selector con el conteo de escenarios', () => {
    expect(
      toSummary({
        id: 'p',
        title: null,
        user_stories: [{ id: 'u', custom_id: '81', title: 'HU', test_cases: [{ count: 4 }] }],
      }),
    ).toEqual({
      id: 'p',
      title: 'Sin título',
      createdAt: undefined,
      userStories: [{ id: 'u', customId: '81', title: 'HU', testCases: 4 }],
    });
  });

  it('detalle: pasos ordenados por número', () => {
    const plan = {
      id: 'p',
      title: 'Plan',
      user_stories: [
        {
          id: 'u',
          test_plan_id: 'p',
          title: 'HU',
          test_cases: [
            {
              user_story_id: 'u',
              title: 'CP',
              test_case_steps: [
                { test_case_id: 'c', step_number: 2, action: 'B' },
                { test_case_id: 'c', step_number: 1, action: 'A' },
              ],
            },
          ],
        },
      ],
    } as DbTestPlanWithRelations;
    expect(toDetail(plan).userStories[0].testCases[0].steps).toEqual(['A', 'B']);
  });
});
