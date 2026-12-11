import {
  AGENT_STEPS,
  AgentMode,
  AgentRun,
  AgentRunContext,
  AgentSettings,
  AgentStepKey,
  AgentStepState,
} from './agent-mode.model';

/**
 * Orquestador del Modo agente, sin dependencias de Angular (se prueba con datos falsos).
 *
 * Ejecuta un paso a la vez. Cada paso es una o pocas llamadas cortas a Vercel
 * (Copilot, Azure DevOps), así ninguna función se acerca al maxDuration de la
 * capa gratuita. Después de cada paso el estado se guarda: si se cierra la
 * pestaña o se cae la red, la corrida continúa desde el último paso terminado.
 */

export interface AgentStepResult {
  /** Cambios al contexto compartido. */
  context?: Partial<AgentRunContext>;
  summary: string;
  /** El paso no aplica (p. ej. desactivado en parámetros): queda como omitido, no como error. */
  skipped?: boolean;
}

export type AgentLogger = (message: string) => void;

/** Lo que el orquestador necesita del mundo exterior (IA, Azure, BD). */
export interface AgentGateway {
  executeStep(key: AgentStepKey, run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult>;
  saveRun(run: AgentRun): Promise<void>;
  saveStep(run: AgentRun, step: AgentStepState): Promise<void>;
}

export interface AgentRunnerHooks {
  /** Se llama cada vez que cambia algo visible (para refrescar el tablero). */
  onChange?(run: AgentRun): void;
  isCancelled?(): boolean;
  /** Espera entre reintentos (en tests se reemplaza para no esperar). */
  sleep?(ms: number): Promise<void>;
}

export const STEP_RETRY_DELAYS_MS = [2000, 6000];

/** Decide si la aprobación de escenarios se da sola o espera al usuario. */
export function decideApproval(
  mode: AgentMode,
  judgeScore: number | null | undefined,
  uncovered: readonly string[] | null | undefined,
  threshold: number,
  outOfScope: readonly string[] | null | undefined = [],
): 'auto' | 'wait' {
  if (mode !== 'unattended') return 'wait';
  if (judgeScore == null || judgeScore < threshold) return 'wait';
  if ((uncovered || []).length > 0) return 'wait';
  if ((outOfScope || []).length > 0) return 'wait';
  return 'auto';
}

export function isProtectedPlan(planId: string, settings: AgentSettings): boolean {
  const id = String(planId || '').trim();
  return !!id && settings.protectedPlanIds.map((p) => String(p).trim()).includes(id);
}

/** Errores que vale la pena reintentar (red, límites de tasa, 5xx). */
export function isRetryableError(error: unknown): boolean {
  const e = error as { status?: number; retryable?: boolean } | null;
  if (e?.retryable === false) return false;
  if (e?.retryable === true) return true;
  const status = Number(e?.status);
  return status === 0 || status === 408 || status === 429 || (status >= 500 && status < 600);
}

/** Error que detiene la corrida sin reintentos (p. ej. plan protegido). */
export class AgentFatalError extends Error {
  readonly retryable = false;
  constructor(message: string) {
    super(message);
    this.name = 'AgentFatalError';
  }
}

export function errorMessage(error: unknown): string {
  const e = error as { error?: { message?: string; userMessage?: string; error?: string }; userMessage?: string; message?: string } | null;
  return e?.error?.userMessage || e?.error?.message || e?.error?.error || e?.userMessage || e?.message || 'Error desconocido';
}

export class AgentRunner {
  constructor(private readonly gateway: AgentGateway, private readonly hooks: AgentRunnerHooks = {}) {}

  /**
   * Avanza la corrida hasta terminar, fallar, quedar esperando aprobación o ser cancelada.
   * Es idempotente: los pasos ya terminados no se repiten.
   */
  async run(run: AgentRun, settings: AgentSettings): Promise<AgentRun> {
    if (run.status === 'completed' || run.status === 'cancelled') return run;
    run.status = 'running';
    run.error = null;
    await this.persistRun(run);

    for (const definition of AGENT_STEPS) {
      const step = this.stepOf(run, definition.key);
      if (step.status === 'done' || step.status === 'skipped') continue;

      if (this.hooks.isCancelled?.()) {
        run.status = 'paused';
        await this.persistRun(run);
        return run;
      }

      run.currentStep = definition.key;

      if (definition.key === 'approval') {
        const proceed = await this.handleApproval(run, step, settings);
        if (!proceed) return run;
        continue;
      }

      const ok = await this.executeWithRetry(run, step, settings, !!definition.optional);
      if (!ok) return run;
    }

    run.status = 'completed';
    run.currentStep = null;
    run.finishedAt = new Date().toISOString();
    await this.persistRun(run);
    return run;
  }

  /** El usuario terminó de revisar los escenarios: marca la aprobación y deja seguir. */
  async approve(run: AgentRun, note?: string): Promise<AgentRun> {
    const step = this.stepOf(run, 'approval');
    const approved = (run.context.scenarios || []).filter((s) => s.decision !== 'rejected');
    if (!approved.length) throw new AgentFatalError('Debes aprobar al menos un escenario.');
    run.context.scenarios = (run.context.scenarios || []).map((s) =>
      s.decision === 'pending' ? { ...s, decision: 'approved' } : s);
    step.status = 'done';
    step.summary = note ? `${approved.length} escenario(s) aprobados (${note})` : `${approved.length} escenario(s) aprobados por el usuario`;
    step.finishedAt = new Date().toISOString();
    step.log = [...step.log, note || 'Aprobado manualmente.'];
    await this.gateway.saveStep(run, step);
    run.status = 'running';
    await this.persistRun(run);
    return run;
  }

  /** Vuelve a ejecutar desde un paso (borra su resultado y el de los siguientes). */
  resetFrom(run: AgentRun, key: AgentStepKey): void {
    const index = AGENT_STEPS.findIndex((s) => s.key === key);
    AGENT_STEPS.slice(index).forEach((definition) => {
      const step = this.stepOf(run, definition.key);
      Object.assign(step, { status: 'pending', summary: null, error: null, log: [], startedAt: null, finishedAt: null, attempt: 0 });
    });
    run.status = 'paused';
    run.finishedAt = null;
  }

  private async handleApproval(run: AgentRun, step: AgentStepState, settings: AgentSettings): Promise<boolean> {
    const judge = run.context.judge;
    const decision = decideApproval(run.mode, judge?.score, judge?.uncovered, settings.autoApproveThreshold, judge?.outOfScope);
    if (decision === 'auto') {
      run.context.scenarios = (run.context.scenarios || []).map((s) =>
        s.decision === 'pending' ? { ...s, decision: 'approved' } : s);
      const count = run.context.scenarios.filter((s) => s.decision === 'approved').length;
      step.status = 'done';
      step.summary = `Aprobación automática: juez ${run.context.judge?.score}/100, ${count} escenario(s)`;
      step.finishedAt = new Date().toISOString();
      step.log = [...step.log, `Puntaje ${run.context.judge?.score} ≥ ${settings.autoApproveThreshold}, sin criterios sin cubrir y sin escenarios fuera de los criterios.`];
      await this.gateway.saveStep(run, step);
      await this.persistRun(run);
      return true;
    }

    step.status = 'waiting';
    step.startedAt = step.startedAt || new Date().toISOString();
    const outside = judge?.outOfScope || [];
    step.summary = run.mode === 'supervised'
      ? 'Esperando tu revisión de escenarios'
      : (judge?.score ?? 0) >= settings.autoApproveThreshold && !(judge?.uncovered || []).length && outside.length
        ? `Juez ${judge?.score}/100, pero ${outside.length} escenario(s) no cubren ningún criterio de la HU: apruébalos o recházalos`
        : `Juez ${judge?.score ?? '—'}/100 bajo el umbral (${settings.autoApproveThreshold}) o con criterios sin cubrir: revisa los escenarios`;
    if (run.mode !== 'supervised' && outside.length) {
      step.log = [...step.log, `No se aprueba solo: fuera de los criterios → ${outside.join(' | ')}`];
    }
    await this.gateway.saveStep(run, step);
    run.status = 'waiting_approval';
    await this.persistRun(run);
    return false;
  }

  private async executeWithRetry(run: AgentRun, step: AgentStepState, settings: AgentSettings, optional: boolean): Promise<boolean> {
    const sleep = this.hooks.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const maxAttempts = STEP_RETRY_DELAYS_MS.length + 1;
    const log: AgentLogger = (message) => {
      step.log = [...step.log, message].slice(-60);
      this.hooks.onChange?.(run);
    };

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      step.status = 'running';
      step.attempt = attempt;
      step.error = null;
      step.startedAt = step.startedAt || new Date().toISOString();
      await this.gateway.saveStep(run, step);
      await this.persistRun(run);

      try {
        const result = await this.gateway.executeStep(step.key, run, settings, log);
        if (this.hooks.isCancelled?.()) {
          step.status = 'pending';
          await this.gateway.saveStep(run, step);
          run.status = 'paused';
          await this.persistRun(run);
          return false;
        }
        run.context = { ...run.context, ...(result.context || {}) };
        step.status = result.skipped ? 'skipped' : 'done';
        step.summary = result.summary;
        step.finishedAt = new Date().toISOString();
        await this.gateway.saveStep(run, step);
        await this.persistRun(run);
        return true;
      } catch (error) {
        const message = errorMessage(error);
        log(`Intento ${attempt}: ${message}`);
        if (attempt < maxAttempts && isRetryableError(error)) {
          await sleep(STEP_RETRY_DELAYS_MS[attempt - 1]);
          continue;
        }
        step.finishedAt = new Date().toISOString();
        step.error = message;
        if (optional && !(error instanceof AgentFatalError)) {
          step.status = 'skipped';
          step.summary = `Omitido: ${message}`;
          await this.gateway.saveStep(run, step);
          await this.persistRun(run);
          return true;
        }
        step.status = 'failed';
        await this.gateway.saveStep(run, step);
        run.status = 'failed';
        run.error = `${step.key}: ${message}`;
        await this.persistRun(run);
        return false;
      }
    }
    return false;
  }

  private stepOf(run: AgentRun, key: AgentStepKey): AgentStepState {
    let step = run.steps.find((s) => s.key === key);
    if (!step) {
      step = { key, status: 'pending', attempt: 0, summary: null, log: [], error: null, startedAt: null, finishedAt: null };
      run.steps.push(step);
    }
    return step;
  }

  private async persistRun(run: AgentRun): Promise<void> {
    run.judgeScore = run.context.judge?.score ?? run.judgeScore ?? null;
    run.huTitle = run.context.hu?.title ?? run.huTitle ?? null;
    await this.gateway.saveRun(run);
    this.hooks.onChange?.(run);
  }
}
