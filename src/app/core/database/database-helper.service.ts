import { Injectable } from '@angular/core';
import { DbTestCaseWithRelations, DbUserStoryWithRelations } from '@shared/models/database.model';
import { DetailedTestCase } from '@shared/models/hu-data.model';

/** Comparaciones puras para decidir qué HUs/casos cambiaron (sin acceso a datos). */
@Injectable({
  providedIn: 'root',
})
export class DatabaseHelperService {
  hasUserStoryChanged(existing: DbUserStoryWithRelations, incoming: DbUserStoryWithRelations): boolean {
    const norm = (v: unknown) => (v === null || v === undefined ? '' : String(v));
    const simplify = (hu: DbUserStoryWithRelations) => ({
      title: norm(hu.title),
      sprint: norm(hu.sprint),
      desc: norm(hu.description),
      ac: norm(hu.acceptance_criteria),
      scope: norm(hu.generated_scope),
      tech: norm(hu.refinement_technique),
      ctx: norm(hu.refinement_context),
      // Note: test_cases are intentionally excluded - TCs are managed by the refiner,
      // NOT by the viewer/generator smartUpdateTestPlan flow.
    });

    return JSON.stringify(simplify(existing)) !== JSON.stringify(simplify(incoming));
  }

  hasTestCaseChanged(existing: DbTestCaseWithRelations, incoming: DetailedTestCase): boolean {
    // Simplificar para comparar
    const simplifyExisting = {
      t: existing.title,
      p: existing.preconditions || '',
      e: existing.expected_results || '',
      pos: existing.position,
      s: (existing.test_case_steps || []).sort((a, b) => a.step_number - b.step_number).map((s) => s.action),
    };

    const simplifyIncoming = {
      t: incoming.title,
      p: incoming.preconditions || '',
      e: incoming.expectedResults || '',
      pos: incoming.position,
      s: (incoming.steps || []).map((s) => s.accion),
    };

    return JSON.stringify(simplifyExisting) !== JSON.stringify(simplifyIncoming);
  }

  makeUserStoryKey(position: number | null | undefined, customId?: string | null): string {
    return `${position ?? -1}::${customId ?? ''}`;
  }

  makeTestCaseKey(userStoryId: string, position: number | null | undefined): string {
    return `${userStoryId}::${position ?? -1}`;
  }
}
