import { Injectable, inject } from '@angular/core';
import {
  DbTestPlan,
  DbUserStory,
  DbTestCase,
  DbTestCaseStep,
  DbRiskStrategy,
  DbTestPlanWithRelations,
  DbUserStoryWithRelations,
  DbTestCaseWithRelations,
} from '@shared/models/database.model';
import { DetailedTestCase } from '@shared/models/hu-data.model';
import { SessionService } from '@core/auth/session.service';
import { errorMessage } from '@shared/utils/error-message';
import { TestPlanPort } from '@core/data/ports/test-plan.port';
import { UserStoryPort } from '@core/data/ports/user-story.port';
import { sortPlanRelations, sortTestCasesByPosition } from './plan-sorting';

// Re-export para compatibilidad
export type {
  DbTestPlan,
  DbUserStory,
  DbTestCase,
  DbTestCaseStep,
  DbRiskStrategy,
  DbTestPlanWithRelations,
  DbUserStoryWithRelations,
  DbTestCaseWithRelations,
};
export { sortPlanRelations, sortTestCasesByPosition };

/* eslint-disable @typescript-eslint/no-explicit-any -- firmas públicas sin cambios */

/**
 * Fachada de datos de planes y HUs. Mantiene la firma pública de siempre (17 consumidores)
 * y delega en los puertos `TestPlanPort` y `UserStoryPort`. Aquí quedan solo la caché,
 * el usuario de la sesión y el manejo de errores que ve la pantalla.
 */
@Injectable({
  providedIn: 'root',
})
export class DatabaseService {
  private readonly session = inject(SessionService);
  private readonly plans = inject(TestPlanPort);
  private readonly stories = inject(UserStoryPort);

  /**
   * Última versión cargada de cada plan, para mostrar al instante al navegar
   * entre detalle, previsualización, secciones y riesgos mientras se consulta
   * la versión actual. Cualquier escritura la invalida.
   */
  private readonly planCache = new Map<string, { plan: DbTestPlanWithRelations; at: number }>();
  private readonly PLAN_CACHE_TTL_MS = 10 * 60 * 1000;

  getCachedTestPlan(id: string): DbTestPlanWithRelations | null {
    const entry = this.planCache.get(id);
    if (!entry || Date.now() - entry.at > this.PLAN_CACHE_TTL_MS) return null;
    return structuredClone(entry.plan);
  }

  invalidateTestPlanCache(id?: string): void {
    if (id) this.planCache.delete(id);
    else this.planCache.clear();
  }

  isReady(): boolean {
    return this.plans.isReady();
  }

  private async getCurrentUserIdOrThrow(): Promise<string> {
    let userId: string | null;
    try {
      userId = await this.session.verifiedUserId();
    } catch (error) {
      throw new Error(`No se pudo obtener usuario autenticado: ${errorMessage(error)}`);
    }
    if (!userId) throw new Error('No hay usuario autenticado para ejecutar esta operación.');
    return userId;
  }

  /** Ejecuta `fn`; ante error lo registra y devuelve `fallback` (comportamiento previo). */
  private async orFallback<T>(label: string, fallback: T, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      console.error(label, error);
      return fallback;
    }
  }

  /** Ejecuta `fn`; ante error lo registra y lo relanza (comportamiento previo). */
  private async logged<T>(label: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      console.error(label, error);
      throw error;
    }
  }

  async saveCompleteTestPlan(testPlan: DbTestPlan, userStories: DbUserStoryWithRelations[]): Promise<string> {
    this.invalidateTestPlanCache();
    try {
      return await this.plans.saveComplete(testPlan, userStories);
    } catch (error) {
      console.error('❌ Error en saveCompleteTestPlan (RPC):', error);
      throw new Error(`Error guardando test plan: ${errorMessage(error)}`);
    }
  }

  async saveIndividualUserStory(userStory: DbUserStoryWithRelations): Promise<string> {
    this.invalidateTestPlanCache();
    return this.logged('❌ Error al guardar HU individual:', () => this.stories.createIndividual(userStory));
  }

  async associateUserStoriesToTestPlan(testPlanId: string, userStoryIds: string[]): Promise<void> {
    return this.logged('❌ Error al asociar HUs:', () => this.stories.assignToTestPlan(testPlanId, userStoryIds));
  }

  async getOrphanUserStories(): Promise<DbUserStoryWithRelations[]> {
    return this.logged('❌ Error al obtener HUs huérfanas:', () => this.stories.listOrphans());
  }

  async getAllTestPlansWithRelations(page: number = 1, pageSize: number = 10): Promise<{ data: any[]; count: number }> {
    return this.logged('❌ Error al obtener test plans:', async () =>
      this.plans.listWithRelations(await this.getCurrentUserIdOrThrow(), page, pageSize),
    );
  }

  /**
   * Planes para el selector de "Nueva ejecución": liviano y paginado.
   * Busca en el servidor por título del plan, ID o título de la HU.
   */
  async getPlansForPicker(
    search: string = '',
    page: number = 1,
    pageSize: number = 25,
  ): Promise<{ data: any[]; count: number; matchedHuIds: string[] }> {
    return this.plans.searchForPicker(await this.getCurrentUserIdOrThrow(), search, page, pageSize);
  }

  async getTestPlanSummariesPaginated(
    page: number = 1,
    pageSize: number = 10,
  ): Promise<{ data: any[]; count: number }> {
    return this.logged('❌ Error en getTestPlanSummariesPaginated:', async () =>
      this.plans.listSummaries(await this.getCurrentUserIdOrThrow(), page, pageSize),
    );
  }

  async getTestPlanHeaders(): Promise<any[]> {
    return this.logged('❌ Error al obtener headers desde la vista:', async () =>
      this.plans.listHeaders(await this.getCurrentUserIdOrThrow()),
    );
  }

  async getTestPlanHeaderById(id: string): Promise<any | null> {
    return this.orFallback('❌ Error al obtener resumen del plan por ID:', null, async () =>
      this.plans.getHeaderById(id, await this.getCurrentUserIdOrThrow()),
    );
  }

  async getTestPlanById(id: string): Promise<DbTestPlanWithRelations | null> {
    return this.orFallback('❌ Error:', null, async () => {
      const data = await this.plans.getById(id, await this.getCurrentUserIdOrThrow());
      const sorted = sortPlanRelations(data);
      if (sorted?.id) this.planCache.set(sorted.id, { plan: structuredClone(sorted), at: Date.now() });
      return sorted;
    });
  }

  /** Número de Azure (custom_id) de cada HU por su uuid; los Test Runs guardan el uuid. */
  async getUserStoryCustomIds(userStoryIds: readonly string[]): Promise<Record<string, string>> {
    const ids = [...new Set(userStoryIds.filter(Boolean))];
    if (!ids.length) return {};
    return this.stories.customIds(ids);
  }

  async getUserStoryWithTestCases(userStoryId: string): Promise<any | null> {
    return this.orFallback('❌ Error al obtener detalles de la HU:', null, async () => {
      const data = await this.stories.getWithTestCases(userStoryId);
      // Orden estable: casos por posición y pasos por número.
      if (data?.test_cases) {
        data.test_cases = sortTestCasesByPosition(data.test_cases).map((tc: any) => ({
          ...tc,
          test_case_steps: [...(tc.test_case_steps || [])].sort(
            (a: any, b: any) => (a.step_number ?? 0) - (b.step_number ?? 0),
          ),
        }));
      }
      return data;
    });
  }

  async updateTestPlan(id: string, updates: Partial<DbTestPlan>): Promise<boolean> {
    this.invalidateTestPlanCache();
    return this.orFallback('❌ Error:', false, async () => {
      await this.plans.update(id, updates, await this.getCurrentUserIdOrThrow());
      return true;
    });
  }

  async getRiskStrategyByTestPlanId(testPlanId: string): Promise<DbRiskStrategy | null> {
    return this.orFallback('❌ Error en getRiskStrategyByTestPlanId:', null, () =>
      this.plans.getRiskStrategy(testPlanId),
    );
  }

  async upsertRiskStrategy(testPlanId: string, riskData: unknown): Promise<boolean> {
    return this.orFallback('❌ Error en upsertRiskStrategy:', false, async () => {
      await this.plans.upsertRiskStrategy(testPlanId, riskData);
      return true;
    });
  }

  async smartUpdateTestPlan(
    testPlanId: string,
    testPlanData: DbTestPlan,
    userStories: DbUserStoryWithRelations[],
  ): Promise<void> {
    this.invalidateTestPlanCache();
    return this.logged('❌ Error en Smart Update:', async () => {
      await this.updateTestPlan(testPlanId, testPlanData);
      const currentTestPlan = await this.getTestPlanById(testPlanId);
      await this.stories.syncPlanUserStories(testPlanId, currentTestPlan?.user_stories || [], userStories);
    });
  }

  async smartUpdateUserStoryTestCases(userStoryId: string, testCases: DetailedTestCase[]): Promise<void> {
    this.invalidateTestPlanCache();
    if (!userStoryId) {
      console.error('❌ smartUpdateUserStoryTestCases: userStoryId is missing!');
      throw new Error('userStoryId is required for smartUpdateUserStoryTestCases');
    }
    return this.logged('❌ Error en smartUpdateUserStoryTestCases:', () =>
      this.stories.syncTestCases(userStoryId, testCases),
    );
  }

  async updateCompleteTestPlan(
    testPlanId: string,
    testPlanData: DbTestPlan,
    userStories: DbUserStoryWithRelations[],
  ): Promise<void> {
    this.invalidateTestPlanCache();
    return this.logged('❌ Error general en updateCompleteTestPlan:', async () => {
      await this.plans.update(testPlanId, testPlanData);
      await this.stories.replacePlanUserStories(testPlanId, userStories);
    });
  }

  async deleteTestPlan(id: string): Promise<boolean> {
    this.invalidateTestPlanCache();
    return this.orFallback('❌ Error:', false, async () => {
      await this.plans.delete(id, await this.getCurrentUserIdOrThrow());
      return true;
    });
  }

  async getStatistics(): Promise<{ testPlans: number; userStories: number; testCases: number }> {
    return this.orFallback(
      '❌ Error al obtener estadísticas:',
      { testPlans: 0, userStories: 0, testCases: 0 },
      async () => this.plans.statistics(await this.getCurrentUserIdOrThrow()),
    );
  }

  /** Guarda el contexto y la técnica con que el analista refinó los escenarios de la HU. */
  async updateUserStoryRefinement(
    userStoryId: string,
    refinementContext: string,
    refinementTechnique: string,
  ): Promise<void> {
    return this.stories.updateRefinement(userStoryId, refinementContext, refinementTechnique);
  }

  async saveHuScenariosTransactional(userStoryId: string, testCases: DetailedTestCase[]): Promise<any> {
    this.invalidateTestPlanCache();
    const payload = testCases.map((tc, index) => ({
      temp_id: `temp_${index}`,
      title: tc.title,
      preconditions: tc.preconditions || '',
      expectedResults: tc.expectedResults || '',
      position: index,
      steps: (tc.steps || []).map((s, sIdx) => ({ step_number: sIdx + 1, action: s.accion })),
    }));
    return this.logged('❌ Error en guardado transaccional:', () =>
      this.stories.saveScenariosSafe(userStoryId, payload),
    );
  }

  /** Elimina casos de una HU (primero sus pasos); solo los que pertenezcan a esa HU. */
  async deleteTestCasesFromUserStory(userStoryId: string, testCaseIds: string[]): Promise<void> {
    if (!userStoryId || !testCaseIds?.length) return;
    this.invalidateTestPlanCache();
    await this.stories.deleteTestCases(userStoryId, testCaseIds);
  }

  /**
   * Guarda un solo caso. Un caso existente conserva su posición; uno nuevo va al final de la HU.
   */
  async saveSingleTestCase(
    userStoryId: string,
    testCase: DetailedTestCase,
    _displayIndex?: number,
  ): Promise<DetailedTestCase> {
    this.invalidateTestPlanCache();
    return this.logged('❌ Error guardando caso individual:', async () => ({
      ...testCase,
      dbId: await this.stories.saveTestCase(userStoryId, testCase),
    }));
  }
}
