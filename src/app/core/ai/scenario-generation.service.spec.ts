import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { AiUnifiedService } from './ai-unified.service';
import { ScenarioGenerationInput, ScenarioGenerationService } from './scenario-generation.service';
import type { DetailedTestCase } from '@shared/models/hu-data.model';

const done = (content: unknown) =>
  of(
    { reasoning: '', content: '', done: false },
    { reasoning: '', content: typeof content === 'string' ? content : JSON.stringify(content), done: true },
  );

describe('ScenarioGenerationService', () => {
  let service: ScenarioGenerationService;
  let ai: jasmine.SpyObj<AiUnifiedService>;

  const criteriaOnly: ScenarioGenerationInput = {
    description: 'Como usuario quiero ingresar',
    acceptanceCriteria: '- **CA-01** login\n- **CA-02** error',
    technique: 'auto',
    contextSource: 'criteria',
  };

  beforeEach(() => {
    ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', [
      'generateTestCasesSmartStream',
      'refineTestCasesDirectStream',
    ]);
    TestBed.configureTestingModule({ providers: [{ provide: AiUnifiedService, useValue: ai }] });
    service = TestBed.inject(ScenarioGenerationService);
  });

  it('buildGenerated arma alcance, casos, títulos y cobertura', () => {
    const generated = service.buildGenerated(
      JSON.stringify({
        scope: 'Alcance',
        testCases: [
          { title: 'Login ok', preconditions: '', steps: ['1. Abrir'], coveredCriteria: ['CA-01'] },
          { title: 'Login error', preconditions: '', pasos: 'Abrir;Fallar', coveredCriteria: ['CA-02'] },
        ],
      }),
      criteriaOnly,
    );
    expect(generated?.scope).toBe('Alcance');
    expect(generated?.titles).toBe('1. Login ok\n2. Login error');
    expect(generated?.cases.length).toBe(2);
    expect(generated?.cases[1].steps).toEqual([
      { numero_paso: 1, accion: 'Abrir' },
      { numero_paso: 2, accion: 'Fallar' },
    ]);
    expect(generated?.coverageGap).toEqual([]);
  });

  it('buildGenerated devuelve null si la respuesta no trae casos', () => {
    expect(service.buildGenerated('no es json', criteriaOnly)).toBeNull();
    expect(service.buildGenerated('{"scope":"x"}', criteriaOnly)).toBeNull();
  });

  it('agrega la referencia técnica solo en casos de back con contexto de código', () => {
    const tc = { title: 'API', preconditions: 'Token', executionLayer: 'back', technicalReference: 'GET /users' };
    expect(service.toTestCase(tc, 'criteria-code').preconditions).toBe('Token. Referencia técnica: GET /users');
    expect(service.toTestCase(tc, 'criteria').preconditions).toBe('Token');
  });

  it('generate en "Solo criterios" hace una sola llamada aunque falte cobertura', async () => {
    ai.generateTestCasesSmartStream.and.returnValue(
      done({ scope: 's', testCases: [{ title: 'A', preconditions: '', steps: ['x'], coveredCriteria: ['CA-01'] }] }),
    );
    const result = await service.generate(criteriaOnly);
    expect(result.cases.length).toBe(1);
    expect(ai.generateTestCasesSmartStream).toHaveBeenCalledTimes(1);
    expect(ai.generateTestCasesSmartStream).toHaveBeenCalledWith(
      criteriaOnly.description,
      criteriaOnly.acceptanceCriteria,
      'auto',
      '',
      '',
      'criteria',
    );
  });

  it('generate con código completa la cobertura con una segunda llamada', async () => {
    const withCode: ScenarioGenerationInput = { ...criteriaOnly, contextSource: 'criteria-code', codeContext: 'ctx' };
    ai.generateTestCasesSmartStream.and.returnValues(
      done({ scope: 's', testCases: [{ title: 'A', preconditions: '', steps: ['x'], coveredCriteria: ['CA-01'] }] }),
      done({ testCases: [{ title: 'B', preconditions: '', steps: ['y'], coveredCriteria: ['CA-02'] }] }),
    );
    const result = await service.generate(withCode);
    expect(result.cases.map((c) => c.title)).toEqual(['A', 'B']);
    expect(result.coverageGap).toEqual([]);
    const request = ai.generateTestCasesSmartStream.calls.argsFor(1)[3];
    expect(request).toContain('CA-02');
  });

  it('generate falla con un mensaje claro si la respuesta llegó incompleta', async () => {
    ai.generateTestCasesSmartStream.and.returnValue(done('{"testCases": '));
    await expectAsync(service.generate(criteriaOnly)).toBeRejectedWithError(/incompleta/);
  });

  it('si la reparación de cobertura falla, devuelve lo generado', async () => {
    const withCode: ScenarioGenerationInput = { ...criteriaOnly, contextSource: 'code', codeContext: 'ctx' };
    ai.generateTestCasesSmartStream.and.returnValues(
      done({ scope: 's', testCases: [{ title: 'A', preconditions: '', steps: ['x'], coveredCriteria: ['CA-01'] }] }),
      throwError(() => new Error('red')),
    );
    spyOn(console, 'warn');
    const result = await service.generate(withCode);
    expect(result.cases.map((c) => c.title)).toEqual(['A']);
  });

  it('refine normaliza los pasos y falla si no hay casos', async () => {
    const cases = [{ title: 'A', preconditions: '', steps: [] }] as unknown as DetailedTestCase[];
    ai.refineTestCasesDirectStream.and.returnValue(done({ testCases: [{ title: 'A2', steps: 'uno;dos' }] }));
    const refined = await service.refine({
      originalInput: { generationMode: 'text' } as never,
      cases,
      technique: 't',
      context: 'c',
    });
    expect(refined[0].title).toBe('A2');
    expect(refined[0].steps.length).toBe(2);

    ai.refineTestCasesDirectStream.and.returnValue(done('{}'));
    await expectAsync(
      service.refine({ originalInput: {} as never, cases, technique: 't', context: 'c' }),
    ).toBeRejectedWithError(/no devolvió/);
  });
});
