import { AgentFatalError, AgentGateway, AgentRunner, decideApproval, isProtectedPlan, isRetryableError } from './agent-runner';
import { AgentRun, AgentSettings, AgentStepKey, EMPTY_RISK_MATRIX, createInitialSteps } from './agent-mode.model';

function makeRun(mode: AgentRun['mode'] = 'unattended'): AgentRun {
  return {
    id: 'run-1', huId: '123', azurePlanId: '7695070', mode, status: 'running', currentStep: null,
    huTitle: null, judgeScore: null, context: {}, error: null, createdAt: '', updatedAt: '', finishedAt: null,
    steps: createInitialSteps(),
  };
}

const settings: AgentSettings = { fieldValues: {}, fieldLabels: {}, protectedPlanIds: ['8113195'], autoApproveThreshold: 85, riskMatrix: { ...EMPTY_RISK_MATRIX }, stageModels: {} };

function makeGateway(overrides: Partial<Record<AgentStepKey, () => Promise<any>>> = {}) {
  const calls: AgentStepKey[] = [];
  const gateway: AgentGateway = {
    executeStep: async (key) => {
      calls.push(key);
      if (overrides[key]) return overrides[key]!();
      if (key === 'judge') return { context: { judge: { score: 92, uncovered: [], issues: [], repaired: 0 }, scenarios: [{ id: 'a', title: 'A', preconditions: '', steps: [], expectedResults: '', coveredCriteria: ['CA-01'], decision: 'pending' }] }, summary: 'ok' };
      return { summary: `${key} ok` };
    },
    saveRun: async () => undefined,
    saveStep: async () => undefined,
  };
  return { gateway, calls };
}

describe('AgentRunner', () => {
  const noSleep = { sleep: async () => undefined };

  it('ejecuta todos los pasos en orden y aprueba solo cuando el juez supera el umbral', async () => {
    const { gateway, calls } = makeGateway();
    const run = await new AgentRunner(gateway, noSleep).run(makeRun(), settings);
    expect(run.status).toBe('completed');
    expect(calls).toEqual(['hu', 'criteria', 'code', 'scenarios', 'judge', 'sections', 'publish', 'risks', 'matrix', 'verify']);
    expect(run.steps.find((s) => s.key === 'approval')?.status).toBe('done');
    expect(run.context.scenarios?.[0].decision).toBe('approved');
  });

  it('en modo supervisado se detiene en la aprobación y continúa después de aprobar', async () => {
    const { gateway, calls } = makeGateway();
    const runner = new AgentRunner(gateway, noSleep);
    const run = await runner.run(makeRun('supervised'), settings);
    expect(run.status).toBe('waiting_approval');
    expect(calls).not.toContain('sections');

    await runner.approve(run);
    const finished = await runner.run(run, settings);
    expect(finished.status).toBe('completed');
    expect(calls.filter((c) => c === 'hu').length).toBe(1);
  });

  it('reintenta errores transitorios y no repite pasos ya terminados', async () => {
    let attempts = 0;
    const { gateway } = makeGateway({
      scenarios: async () => {
        attempts++;
        if (attempts < 2) throw Object.assign(new Error('timeout'), { status: 504 });
        return { summary: 'ok' };
      },
    });
    const run = await new AgentRunner(gateway, noSleep).run(makeRun(), settings);
    expect(run.status).toBe('completed');
    expect(attempts).toBe(2);
  });

  it('un paso opcional que falla se omite y la corrida sigue', async () => {
    const { gateway } = makeGateway({ code: async () => { throw new Error('Sin PRs vinculados'); } });
    const run = await new AgentRunner(gateway, noSleep).run(makeRun(), settings);
    expect(run.status).toBe('completed');
    expect(run.steps.find((s) => s.key === 'code')?.status).toBe('skipped');
  });

  it('un paso que no aplica queda omitido sin error', async () => {
    const { gateway } = makeGateway({ risks: async () => ({ summary: 'Desactivado en parámetros', skipped: true }) });
    const run = await new AgentRunner(gateway, noSleep).run(makeRun(), settings);
    const step = run.steps.find((s) => s.key === 'risks');
    expect(run.status).toBe('completed');
    expect(step?.status).toBe('skipped');
    expect(step?.error).toBeNull();
  });

  it('un error fatal detiene la corrida sin reintentar', async () => {
    let attempts = 0;
    const { gateway, calls } = makeGateway({
      publish: async () => { attempts++; throw new AgentFatalError('plan protegido'); },
    });
    const run = await new AgentRunner(gateway, noSleep).run(makeRun(), settings);
    expect(run.status).toBe('failed');
    expect(attempts).toBe(1);
    expect(calls).not.toContain('risks');
    expect(run.error).toContain('plan protegido');
  });

  it('se pausa si el usuario cancela entre pasos', async () => {
    let cancelled = false;
    const { gateway, calls } = makeGateway({ criteria: async () => { cancelled = true; return { summary: 'ok' }; } });
    const run = await new AgentRunner(gateway, { ...noSleep, isCancelled: () => cancelled }).run(makeRun(), settings);
    expect(run.status).toBe('paused');
    expect(calls).toEqual(['hu', 'criteria']);
  });

  it('resetFrom deja pendientes el paso elegido y los siguientes', async () => {
    const { gateway } = makeGateway();
    const runner = new AgentRunner(gateway, noSleep);
    const run = await runner.run(makeRun(), settings);
    runner.resetFrom(run, 'risks');
    expect(run.steps.find((s) => s.key === 'publish')?.status).toBe('done');
    expect(run.steps.find((s) => s.key === 'risks')?.status).toBe('pending');
    expect(run.steps.find((s) => s.key === 'verify')?.status).toBe('pending');
  });
});

describe('reglas del agente', () => {
  it('decideApproval', () => {
    expect(decideApproval('unattended', 90, [], 85)).toBe('auto');
    expect(decideApproval('unattended', 80, [], 85)).toBe('wait');
    expect(decideApproval('unattended', 95, ['CA-02'], 85)).toBe('wait');
    expect(decideApproval('supervised', 100, [], 85)).toBe('wait');
    expect(decideApproval('unattended', null, [], 85)).toBe('wait');
    expect(decideApproval('unattended', 95, [], 85, ['Regresión – X (RT-06)'])).toBe('wait');
    expect(decideApproval('unattended', 95, [], 85, [])).toBe('auto');
  });

  it('isProtectedPlan', () => {
    expect(isProtectedPlan('8113195', settings)).toBeTrue();
    expect(isProtectedPlan(' 8113195 ', settings)).toBeTrue();
    expect(isProtectedPlan('7695070', settings)).toBeFalse();
  });

  it('isRetryableError', () => {
    expect(isRetryableError({ status: 0 })).toBeTrue();
    expect(isRetryableError({ status: 429 })).toBeTrue();
    expect(isRetryableError({ status: 503 })).toBeTrue();
    expect(isRetryableError({ status: 400 })).toBeFalse();
    expect(isRetryableError(new AgentFatalError('x'))).toBeFalse();
  });
});
