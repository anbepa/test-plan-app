import { Injectable, inject } from '@angular/core';
import {
  DbTestPlan,
  DbRiskStrategy,
  DbTestPlanWithRelations,
  DbUserStoryWithRelations,
  TestPlanSummary,
} from '@domain/models/database.model';
import { DetailedTestCase } from '@domain/models/hu-data.model';
import { SessionService } from '@core/auth/session.service';
import { errorMessage } from '@shared/utils/error-message';
import {
  type PickerPage,
  TestPlanGateway,
  type TestPlanPickerRow,
} from '@domain/models/test-plan/gateway/test-plan.gateway';
import { UserStoryGateway } from '@domain/models/user-story/gateway/user-story.gateway';
import { sortPlanRelations, sortTestCasesByPosition } from './plan-sorting';
import { logError } from '@shared/utils/log-error';

// Re-export para compatibilidad
export type { DbTestPlan, DbTestPlanWithRelations, DbUserStoryWithRelations };
export { sortTestCasesByPosition };

/**
 * Fachada de datos de planes y HUs. Mantiene la firma pública de siempre (17 consumidores)
 * y delega en los puertos `TestPlanGateway` y `UserStoryGateway`. Aquí quedan solo la caché,
 * el usuario de la sesión y el manejo de errores que ve la pantalla.
 */
@Injectable({
  providedIn: 'root',
})
export class DatabaseService {
  private readonly session = inject(SessionService);
  private readonly plans = inject(TestPlanGateway);
  private readonly stories = inject(UserStoryGateway);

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

  /** Para consultar basta la sesión del navegador: la base de datos valida el token en cada petición. */
  private readerId(): Promise<string> {
    return this.session.requireUserId('No hay usuario autenticado para ejecutar esta operación.');
  }

  /** Para escribir, el usuario se verifica antes con el proveedor de identidad (va a la red). */
  private async writerId(): Promise<string> {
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
      logError(label, error);
      return fallback;
    }
  }

  /** Ejecuta `fn`; ante error lo registra y lo relanza (comportamiento previo). */
  private async logged<T>(label: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      logError(label, error);
      throw error;
    }
  }

  async saveCompleteTestPlan(testPlan: DbTestPlan, userStories: DbUserStoryWithRelations[]): Promise<string> {
    this.invalidateTestPlanCache();
    try {
      return await this.plans.saveComplete(testPlan, userStories);
    } catch (error) {
      logError('Error en saveCompleteTestPlan (RPC)', error);
      throw new Error(`Error guardando test plan: ${errorMessage(error)}`);
    }
  }

  /**
   * Planes para el selector de "Nueva ejecución": liviano y paginado.
   * Busca en el servidor por título del plan, ID o título de la HU.
   */
  async getPlansForPicker(
    search: string = '',
    page: number = 1,
    pageSize: number = 25,
  ): Promise<PickerPage<TestPlanPickerRow>> {
    return this.plans.searchForPicker(await this.readerId(), search, page, pageSize);
  }

  async getTestPlanHeaders(): Promise<TestPlanSummary[]> {
    return this.logged('❌ Error al obtener headers desde la vista:', async () =>
      this.plans.listHeaders(await this.readerId()),
    );
  }

  async getTestPlanHeaderById(id: string): Promise<TestPlanSummary | null> {
    return this.orFallback('❌ Error al obtener resumen del plan por ID:', null, async () =>
      this.plans.getHeaderById(id, await this.readerId()),
    );
  }

  async getTestPlanById(id: string): Promise<DbTestPlanWithRelations | null> {
    return this.orFallback('❌ Error:', null, async () => {
      const data = await this.plans.getById(id, await this.readerId());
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

  async getUserStoryWithTestCases(userStoryId: string): Promise<DbUserStoryWithRelations | null> {
    return this.orFallback('❌ Error al obtener detalles de la HU:', null, async () => {
      const data = await this.stories.getWithTestCases(userStoryId);
      // Orden estable: casos por posición y pasos por número.
      if (data?.test_cases) {
        data.test_cases = sortTestCasesByPosition(data.test_cases).map((tc) => ({
          ...tc,
          test_case_steps: [...(tc.test_case_steps || [])].sort((a, b) => (a.step_number ?? 0) - (b.step_number ?? 0)),
        }));
      }
      return data;
    });
  }

  async updateTestPlan(id: string, updates: Partial<DbTestPlan>): Promise<boolean> {
    this.invalidateTestPlanCache();
    return this.orFallback('❌ Error:', false, async () => {
      await this.plans.update(id, updates, await this.writerId());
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
      logError('smartUpdateUserStoryTestCases: userStoryId is missing!');
      throw new Error('userStoryId is required for smartUpdateUserStoryTestCases');
    }
    return this.logged('❌ Error en smartUpdateUserStoryTestCases:', () =>
      this.stories.syncTestCases(userStoryId, testCases),
    );
  }

  async deleteTestPlan(id: string): Promise<boolean> {
    this.invalidateTestPlanCache();
    return this.orFallback('❌ Error:', false, async () => {
      await this.plans.delete(id, await this.writerId());
      return true;
    });
  }

  /** Guarda el contexto y la técnica con que el analista refinó los escenarios de la HU. */
  async updateUserStoryRefinement(
    userStoryId: string,
    refinementContext: string,
    refinementTechnique: string,
  ): Promise<void> {
    return this.stories.updateRefinement(userStoryId, refinementContext, refinementTechnique);
  }

  async saveHuScenariosTransactional(userStoryId: string, testCases: DetailedTestCase[]): Promise<unknown> {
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
