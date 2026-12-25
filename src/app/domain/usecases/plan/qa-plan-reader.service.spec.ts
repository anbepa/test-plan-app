import type { DbTestPlanWithRelations } from '@domain/models/database.model';
import { TestBed } from '@angular/core/testing';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { QaPlanReaderService, findScenarios, toDetail, toSummary } from './qa-plan-reader.service';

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

describe('QaPlanReaderService · buscar dentro de los escenarios', () => {
  const testCase = (title: string, action: string) => ({
    title,
    preconditions: '',
    expectedResults: '',
    steps: [action],
  });
  const plan = {
    id: 'p',
    title: 'Plan',
    userStories: [
      {
        id: 'u',
        customId: '81',
        title: 'HU',
        sprint: '',
        acceptanceCriteria: '',
        testCases: [
          testCase('Carga correcta', 'Cargar el archivo'),
          testCase('Registros duplicados', 'Cargar una factura repetida en la validación'),
        ],
      },
    ],
  };

  it('encuentra por el contenido, sin importar tildes ni plurales, y da el número de CP', () => {
    const found = findScenarios([plan], 'facturas validacion');
    expect([found.total, found.searched, found.exact]).toEqual([1, 2, true]);
    expect(found.matches[0]).toEqual(jasmine.objectContaining({ planId: 'p', huId: '81', n: 2 }));
  });

  it('si ninguno tiene todas las palabras da los más cercanos y lo dice; sin coincidencias, vacío', () => {
    // «duplicadas» encuentra «duplicados», y pesa más que «cargar», que está en los dos.
    const closest = findScenarios([plan], 'cargar duplicadas extranjera');
    expect([closest.total, closest.exact, closest.matches[0].n]).toEqual([2, false, 2]);
    const near = findScenarios([plan], 'factura moneda extranjera');
    expect([near.total, near.exact]).toEqual([1, false]);
    expect(findScenarios([plan], 'castigo')).toEqual({ matches: [], total: 0, searched: 2, exact: false });
  });

  it('lee todos los planes del usuario', async () => {
    const db = jasmine.createSpyObj<DatabaseService>('DatabaseService', ['getPlansForPicker', 'getTestPlanById']);
    const ids = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` }));
    db.getPlansForPicker.and.resolveTo({ data: ids, count: 8 } as never);
    db.getTestPlanById.and.callFake(async (id: string) =>
      id === 'p3'
        ? null
        : ({
            id,
            user_stories: [{ id: 'u', test_cases: [{ title: 'Factura' }] }],
          } as unknown as DbTestPlanWithRelations),
    );
    TestBed.configureTestingModule({ providers: [{ provide: DatabaseService, useValue: db }] });
    expect((await TestBed.inject(QaPlanReaderService).searchScenarios('factura')).total).toBe(7);
  });
});
