import type { DbTestPlanWithRelations } from '@domain/models/database.model';
import { TestBed } from '@angular/core/testing';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { QaPlanReaderService, toDetail, toSummary } from './qa-plan-reader.service';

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

  it('la búsqueda informa cuántos planes hay en total, no solo los de la página', async () => {
    const db = jasmine.createSpyObj<DatabaseService>('DatabaseService', ['getPlansForPicker']);
    db.getPlansForPicker.and.resolveTo({ data: [{ id: 'p', title: 'Plan', user_stories: [] }], count: 26 } as never);
    TestBed.configureTestingModule({ providers: [{ provide: DatabaseService, useValue: db }] });
    const found = await TestBed.inject(QaPlanReaderService).searchPlans('');
    expect([found.plans.length, found.total]).toEqual([1, 26]);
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
