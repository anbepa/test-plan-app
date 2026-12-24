import { Injectable, inject } from '@angular/core';
import { DatabaseService } from '../data/database.service';
import type { DbTestCaseWithRelations, DbUserStoryWithRelations } from '@domain/models/database.model';
import { HUData, PlanExecution } from '@domain/models/hu-data.model';
import { buildSyncPreview, matchExecutionToPlan, SyncChange, SyncPreview } from './execution-plan-sync';
import { logError } from '@shared/utils/log-error';

export interface PlanSyncResult {
  applied: number;
  failures: string[];
  /** HU tal como quedó en la BD después de sincronizar (null si no se pudo releer). */
  updatedHu: HUData | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Casos leídos de la BD: siempre traen `id`. */
const casesOf = (hu: DbUserStoryWithRelations) => (hu.test_cases || []) as (DbTestCaseWithRelations & { id: string })[];

/**
 * Lleva al plan de pruebas (tablas user_stories → test_cases → test_case_steps)
 * los escenarios agregados, editados o eliminados en una ejecución.
 * La comparación vive en execution-plan-sync.ts (funciones puras).
 */
@Injectable({ providedIn: 'root' })
export class ExecutionPlanSyncService {
  private databaseService = inject(DatabaseService);

  /** UUID de la HU en user_stories, a partir de la ejecución y/o la HU cargada. */
  resolveHuDbUuid(execution: PlanExecution | null, hu?: HUData | null): string | null {
    const candidates = [execution?.huDbUuid, hu?.dbUuid, hu?.id, execution?.huId];
    return candidates.find((c) => !!c && UUID_RE.test(c)) || null;
  }

  async preview(execution: PlanExecution, huUuid: string): Promise<SyncPreview> {
    const huDb = await this.databaseService.getUserStoryWithTestCases(huUuid);
    if (!huDb) throw new Error('No se pudo leer la HU del plan de pruebas.');
    if (!execution.huDbUuid) execution.huDbUuid = huDb.id;
    return buildSyncPreview(execution, casesOf(huDb));
  }

  /**
   * Aplica los cambios seleccionados y actualiza la ejecución en memoria
   * (dbId de casos y pasos, marcas de eliminados). Quien llama guarda la ejecución.
   */
  async apply(
    execution: PlanExecution,
    huUuid: string,
    selected: SyncChange[],
    baseHu?: HUData | null,
  ): Promise<PlanSyncResult> {
    let applied = 0;
    const failures: string[] = [];

    // 1) Eliminaciones
    const deletions = selected.filter((c) => c.kind === 'delete' && c.planCaseId);
    if (deletions.length > 0) {
      try {
        await this.databaseService.deleteTestCasesFromUserStory(
          huUuid,
          deletions.map((c) => c.planCaseId!),
        );
        applied += deletions.length;
      } catch (error) {
        logError('[PLAN-SYNC] Error eliminando casos', error);
        failures.push(...deletions.map((c) => c.title));
      }
    }

    // 2) Actualizaciones y creaciones, en el orden de la ejecución
    const upserts = selected.filter((c) => c.kind !== 'delete');
    const byExecId = new Map(upserts.map((c) => [c.execTestCaseId!, c]));
    for (const tc of execution.testCases) {
      const change = byExecId.get(tc.testCaseId);
      if (!change) continue;
      try {
        const saved = await this.databaseService.saveSingleTestCase(huUuid, {
          dbId: change.kind === 'update' ? change.planCaseId : undefined,
          title: tc.title.trim(),
          preconditions: tc.preconditions || '',
          expectedResults: tc.expectedResults || '',
          steps: (tc.steps || []).map((s, i) => ({ numero_paso: i + 1, accion: (s.accion || '').trim() })),
        });
        tc.dbId = saved.dbId;
        applied++;
      } catch (error) {
        logError(`[PLAN-SYNC] Error guardando "${tc.title}":`, error);
        failures.push(tc.title);
      }
    }

    // 3) Releer la HU (fuente de verdad), re-vincular ids y verificar
    const huDb = await this.databaseService.getUserStoryWithTestCases(huUuid);
    if (!huDb) {
      return { applied, failures, updatedHu: null };
    }

    const planCases = casesOf(huDb);
    const planById = new Map(planCases.map((p) => [p.id, p]));
    const matches = matchExecutionToPlan(execution.testCases, planCases);
    for (const tc of execution.testCases) {
      const planId = matches.get(tc.testCaseId);
      if (!planId) continue;
      tc.dbId = planId;
      if (!byExecId.has(tc.testCaseId)) continue;
      const planSteps = planById.get(planId)?.test_case_steps || [];
      tc.steps
        .filter((s) => (s.accion || '').trim())
        .forEach((s, i) => {
          s.dbId = planSteps[i]?.id;
        });
    }

    // RLS puede rechazar en silencio un update o un delete: confirmar contra la BD
    const remaining = buildSyncPreview(execution, planCases).changes;
    for (const change of selected) {
      const stillPending = remaining.some(
        (r) =>
          r.kind === change.kind &&
          (change.kind === 'delete' ? r.planCaseId === change.planCaseId : r.execTestCaseId === change.execTestCaseId),
      );
      if (stillPending && !failures.includes(change.title)) {
        failures.push(change.title);
        applied = Math.max(0, applied - 1);
      }
    }

    // Limpiar marcas de eliminados que ya no existen en la HU
    const existingIds = new Set(planCases.map((p) => p.id));
    const existingTitles = new Set(
      planCases.map((p) =>
        String(p.title || '')
          .trim()
          .toLowerCase(),
      ),
    );
    execution.deletedTestCaseDbIds = (execution.deletedTestCaseDbIds || []).filter((id) => existingIds.has(id));
    execution.deletedTestCaseTitles = (execution.deletedTestCaseTitles || []).filter((t) => existingTitles.has(t));
    execution.huDbUuid = huDb.id;
    execution.updatedAt = Date.now();

    const updatedHu: HUData = {
      ...(baseHu || ({} as HUData)),
      id: huDb.custom_id || huDb.id!,
      dbUuid: huDb.id,
      title: huDb.title,
      sprint: huDb.sprint || baseHu?.sprint || '',
      originalInput: baseHu?.originalInput || {
        generationMode: (huDb.generation_mode || 'text') as 'text',
        description: huDb.description || '',
        acceptanceCriteria: huDb.acceptance_criteria || '',
      },
      detailedTestCases: planCases.map((p) => ({
        dbId: p.id,
        title: p.title,
        preconditions: p.preconditions || '',
        expectedResults: p.expected_results || '',
        position: p.position,
        steps: (p.test_case_steps || []).map((st) => ({
          dbId: st.id,
          numero_paso: st.step_number,
          accion: st.action,
        })),
      })),
    };

    return { applied, failures, updatedHu };
  }
}
