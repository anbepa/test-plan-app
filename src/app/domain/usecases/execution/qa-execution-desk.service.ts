import { Injectable, inject } from '@angular/core';
import { SessionService } from '@core/auth/session.service';
import type {
  QaCaseResult,
  QaEvidenceItem,
  QaExecutionDesk,
  QaHandoff,
  QaRunStep,
  QaTestRunDetail,
  QaTestRunSummary,
} from '@core/ai/qa-agent/qa-agent.models';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import {
  TestRunGateway,
  testRunFromRecord,
  testRunProgressOf,
  type TestRunRecord,
} from '@domain/models/test-run/gateway/test-run.gateway';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { SerenityReportGateway } from '@domain/models/serenity-report/gateway/serenity-report.gateway';
import type { ExecutionStep, HUData, PlanExecution, TestCaseExecution } from '@domain/models/hu-data.model';
import { fileBytes } from '@core/ai/qa-agent/chat-files';
import { errorMessage } from '@shared/utils/error-message';
import { evidenceFromFile } from '@shared/utils/evidence-from-file';

const RESULT_LABEL: Record<QaCaseResult, string> = {
  pending: 'Pendiente',
  'in-progress': 'En curso',
  completed: 'Pasó',
  failed: 'Falló',
};

function summaryOf(r: TestRunRecord, huNumber?: string): QaTestRunSummary {
  return {
    id: r.id,
    name: r.name || '',
    status: r.status || 'Pending',
    huId: huNumber || r.hu_id || '',
    huTitle: r.hu_title || '',
    planId: r.test_plan_id || '',
    planTitle: r.test_plan_title || '',
    total: r.total_test_cases || 0,
    completed: r.completed_test_cases || 0,
    executionId: r.execution_id || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Estado y avance según los escenarios de la ejecución: es lo que muestra la pantalla. */
function withStatuses(run: QaTestRunSummary, statuses: readonly string[] | undefined): QaTestRunSummary {
  if (!statuses?.length) return run;
  const { status, completed, total } = testRunProgressOf(statuses);
  return {
    ...run,
    status: run.status === 'Blocked' && status === 'Pending' ? run.status : status,
    completed,
    total,
    failed: statuses.filter((s) => s === 'failed').length,
  };
}

const evidencesOf = (tc: TestCaseExecution) =>
  (tc.steps ?? []).reduce((count, step) => count + (step.evidences?.length ?? 0), 0);

const stepsOf = (steps: { accion: string; evidences?: { fileName: string }[] }[] | undefined): QaRunStep[] =>
  (steps ?? []).map((step, i) => ({
    n: i + 1,
    action: step.accion,
    evidences: (step.evidences ?? []).map((evidence) => evidence.fileName),
  }));

/** Escenarios que incluye un Test Run (todos, o los elegidos por dbId o título). */
export function runCases(record: TestRunRecord, hu: HUData) {
  const cases = hu.detailedTestCases || [];
  if (record.include_all_test_cases !== false || !record.selected_test_case_ids?.length) return cases;
  const selected = new Set(record.selected_test_case_ids);
  return cases.filter((tc) => selected.has(tc.dbId || tc.title));
}

/**
 * Ejecución manual para el Agente de QA: Test Runs, resultados por escenario, preparar la carga de
 * evidencias y lanzar el reporte Serenity. Usa los mismos repositorios y servicios que las
 * pantallas de "Ejecución manual", con el mismo criterio de estado.
 */
@Injectable()
export class QaExecutionDeskService implements QaExecutionDesk {
  private readonly runs = inject(TestRunGateway);
  private readonly storage = inject(ExecutionStorageService);
  private readonly session = inject(SessionService);
  private readonly database = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly serenity = inject(SerenityReportGateway);

  /** Test Runs del usuario; el filtro acepta el número de la HU en Azure o su uuid en la app. */
  async listRuns(huId?: string): Promise<QaTestRunSummary[]> {
    const [records, executions] = await Promise.all([
      this.userId().then((userId) => this.runs.listByUser(userId)),
      // Sin este detalle la lista sale igual, con el avance guardado en la corrida.
      this.storage.getExecutionSummaries().catch(() => []),
    ]);
    const numbers = await this.database.getUserStoryCustomIds(records.map((r) => r.hu_id));
    const statuses = new Map(executions.map((e) => [e.id, e.statuses]));
    const key = huId?.trim();
    return records
      .filter((r) => !key || r.hu_id === key || numbers[r.hu_id] === key)
      .map((r) => withStatuses(summaryOf(r, numbers[r.hu_id]), statuses.get(r.execution_id || '')));
  }

  async getRun(runId: string): Promise<QaTestRunDetail> {
    const record = await this.record(runId);
    const execution = record.execution_id ? await this.storage.getExecution(record.execution_id) : null;
    // Los resultados están en la ejecución: se leen aunque el plan o la HU ya no existan.
    const hu = await this.hu(record).catch((error: unknown) => {
      if (execution?.testCases.length) return null;
      throw error;
    });
    // Una ejecución guardada sin escenarios es un error de datos: se dice, no se disimula.
    if (execution && !execution.testCases.length) {
      throw new Error(
        `La ejecución ${execution.id} del Test Run quedó sin escenarios (la HU tiene ${hu ? runCases(record, hu).length : 0}). Hay que recrearla desde "Ejecución manual" o crear otro Test Run.`,
      );
    }
    const cases = execution
      ? execution.testCases.map((tc, i) => ({
          n: i + 1,
          title: tc.title,
          status: tc.status,
          notes: tc.notes,
          evidences: evidencesOf(tc),
          steps: stepsOf(tc.steps),
        }))
      : runCases(record, hu!).map((tc, i) => ({
          n: i + 1,
          title: tc.title,
          status: 'pending' as const,
          steps: stepsOf(tc.steps),
        }));
    const run = withStatuses(
      summaryOf(record, hu?.id),
      execution?.testCases.map((tc) => tc.status),
    );
    return { ...run, cases, ...(hu ? {} : { orphan: true }) };
  }

  async createRun(input: {
    planId: string;
    huId: string;
    name: string;
    notes?: string;
    cases?: number[];
  }): Promise<QaTestRunSummary> {
    const plan = await this.database.getTestPlanById(input.planId);
    if (!plan) throw new Error(`No existe el plan ${input.planId}.`);
    const hu = this.findHu(this.mapper.mapDbTestPlanToHUList(plan), input.huId);
    const all = hu.detailedTestCases || [];
    if (!all.length) throw new Error(`La HU ${hu.id} no tiene escenarios.`);
    const picked = input.cases?.length ? input.cases.map((n) => all[n - 1]) : all;
    if (picked.some((tc) => !tc)) throw new Error(`La HU tiene ${all.length} escenarios: revisa los números.`);
    const record: TestRunRecord = {
      id: `tr-${crypto.randomUUID().replace(/-/g, '').substring(0, 12)}`,
      user_id: await this.userId(),
      // La pantalla de ejecución busca la HU por su uuid (dbUuid): se guarda igual que allí.
      hu_id: hu.dbUuid || hu.id,
      hu_title: hu.title,
      test_plan_id: input.planId,
      test_plan_title: plan.title,
      name: input.name.trim(),
      status: 'Pending',
      notes: input.notes?.trim() || '',
      tags: [],
      include_all_test_cases: !input.cases?.length,
      selected_test_case_ids: input.cases?.length ? picked.map((tc) => tc.dbId || tc.title) : [],
      total_test_cases: picked.length,
      completed_test_cases: 0,
    };
    await this.runs.create(record);
    return summaryOf(record, hu.id);
  }

  async updateResults(
    runId: string,
    results: { case: number; status: QaCaseResult; notes?: string }[],
    dryRun = false,
  ): Promise<{ changes: string[]; status: string; completed: number; total: number }> {
    const record = await this.record(runId);
    const { execution, isNew } = await this.openExecution(record);
    const cases = execution.testCases.map((tc) => ({ ...tc }));
    const changes: string[] = [];
    for (const r of results) {
      const tc = cases[r.case - 1];
      if (!tc) throw new Error(`La ejecución tiene ${cases.length} escenarios: no existe el CP${r.case}.`);
      const before = tc.status;
      tc.status = r.status;
      if (r.notes !== undefined) tc.notes = r.notes.trim();
      if (r.status === 'completed' || r.status === 'failed') tc.completedAt = Date.now();
      changes.push(
        `CP${r.case} ${tc.title}: ${RESULT_LABEL[before]} → ${RESULT_LABEL[r.status]}${r.notes ? ` (nota: ${r.notes.trim()})` : ''}`,
      );
    }
    const progress = testRunProgressOf(cases.map((tc) => tc.status));
    if (!dryRun) {
      await this.saveExecution(record, { ...execution, testCases: cases }, isNew);
      await this.runs.updateProgress(record.id, await this.userId(), progress);
    }
    return { changes, ...progress };
  }

  async addEvidence(
    runId: string,
    items: QaEvidenceItem[],
    dryRun = false,
  ): Promise<{ saved: string[]; failed: string[] }> {
    const record = await this.record(runId);
    const { execution, isNew } = await this.openExecution(record);
    const places = items.map((item) => ({ item, step: this.findStep(execution, item) }));
    const label = ({ file, case: n, step }: QaEvidenceItem) => `CP${n} · paso ${step} ← «${file.name}»`;
    if (dryRun) return { saved: items.map(label), failed: [] };

    const saved: string[] = [];
    const failed: string[] = [];
    for (const { item, step } of places) {
      try {
        const { file, kind, description, lines, sheet } = item;
        const evidence = await evidenceFromFile(
          { ...file, kind, bytes: fileBytes(file), description, lines, sheet },
          step.stepId,
        );
        await this.storage.saveImage(evidence, execution.id);
        step.evidences = [...(step.evidences ?? []), evidence];
        saved.push(label(item));
      } catch (error: unknown) {
        failed.push(`${label(item)}: ${errorMessage(error) || 'no se pudo guardar'}`);
      }
    }
    if (saved.length) await this.saveExecution(record, execution, isNew);
    return { saved, failed };
  }

  private findStep(execution: PlanExecution, { case: n, step: stepNumber }: QaEvidenceItem): ExecutionStep {
    const tc = execution.testCases[n - 1];
    if (!tc) throw new Error(`La ejecución tiene ${execution.testCases.length} escenarios: no existe el CP${n}.`);
    const step = tc.steps?.[stepNumber - 1];
    if (!step) throw new Error(`El CP${n} tiene ${tc.steps?.length ?? 0} pasos: no existe el paso ${stepNumber}.`);
    return step;
  }

  /**
   * La ejecución guardada del Test Run, o una nueva si nunca se ha ejecutado. Si no se pudo leer, falla:
   * empezar una nueva dejaría sin enlace los resultados y evidencias que ya tiene.
   */
  private async openExecution(record: TestRunRecord): Promise<{ execution: PlanExecution; isNew: boolean }> {
    const existing = record.execution_id
      ? await this.storage.getExecution(record.execution_id, { throwOnError: true })
      : null;
    if (existing) return { execution: existing, isNew: false };
    const hu = await this.hu(record);
    const execution = this.storage.createPlanExecution(hu.id, hu.title, runCases(record, hu));
    return { execution: { ...execution, huDbUuid: hu.dbUuid }, isNew: true };
  }

  private async saveExecution(record: TestRunRecord, execution: PlanExecution, isNew: boolean): Promise<void> {
    const updated: PlanExecution = { ...execution, updatedAt: Date.now() };
    await this.storage.saveExecutionNow(updated);
    if (isNew) await this.runs.linkExecution(record.id, await this.userId(), updated.id);
  }

  async runHandoff(runId: string): Promise<QaHandoff> {
    return this.handoff(await this.record(runId), (name) => `Abrir la ejecución «${name}»`);
  }

  async evidenceHandoff(runId: string, azurePlanId: number): Promise<QaHandoff> {
    const record = await this.record(runId);
    if (!record.execution_id) {
      throw new Error(
        'La ejecución todavía no tiene resultados: marca resultados o ejecútala antes de cargar evidencias.',
      );
    }
    return this.handoff(record, (name) => `Abrir la carga de evidencias de «${name}» (Test Plan ${azurePlanId})`, {
      evidencePlanId: String(azurePlanId),
    });
  }

  private async handoff(
    record: TestRunRecord,
    label: (name: string) => string,
    extra: Record<string, unknown> = {},
  ): Promise<QaHandoff> {
    const hu = await this.hu(record);
    return {
      label: label(record.name || record.id),
      url: '/viewer/execute-plan',
      state: {
        hu: { ...hu, detailedTestCases: runCases(record, hu) },
        testPlanId: record.test_plan_id,
        testPlanTitle: record.test_plan_title,
        testRunId: record.id,
        testRunName: record.name,
        executionId: record.execution_id,
        forceNewExecution: false,
        ...extra,
      },
    };
  }

  async generateSerenity(runId: string): Promise<string> {
    const record = await this.record(runId);
    if (!record.execution_id)
      throw new Error('La ejecución no tiene resultados todavía: no hay datos para el reporte.');
    await this.serenity.generateReport(testRunFromRecord(record));
    const state = this.serenity.state;
    if (state.phase === 'error')
      throw new Error(state.error || state.message || 'No se pudo lanzar el reporte Serenity.');
    return `Reporte Serenity lanzado para «${record.name}». ${state.message || ''} Lo ves en el historial de reportes de la ejecución.`.trim();
  }

  private async userId(): Promise<string> {
    return this.session.requireUserId('Inicia sesión para usar la ejecución manual.');
  }

  private async record(runId: string): Promise<TestRunRecord> {
    const record = (await this.runs.listByUser(await this.userId())).find((r) => r.id === runId.trim());
    if (!record) throw new Error(`No existe el Test Run ${runId}. Búscalo con list_test_runs.`);
    return record;
  }

  private async hu(record: TestRunRecord): Promise<HUData> {
    if (!record.test_plan_id) throw new Error('El Test Run no está asociado a un plan.');
    const plan = await this.database.getTestPlanById(record.test_plan_id);
    if (!plan) throw new Error(`El plan ${record.test_plan_id} del Test Run ya no existe.`);
    return this.findHu(this.mapper.mapDbTestPlanToHUList(plan), record.hu_id);
  }

  private findHu(list: HUData[], huId: string): HUData {
    const key = huId.trim();
    const hu = list.find((x) => x.id === key || x.dbUuid === key);
    if (!hu) throw new Error(`La HU ${huId} no está en el plan. HU del plan: ${list.map((x) => x.id).join(', ')}.`);
    return hu;
  }
}
