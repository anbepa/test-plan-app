import { Injectable, inject } from '@angular/core';
import { EvidenceStoragePort } from '@core/data/ports/evidence-storage.port';
import { ExecutionRecordsPort, type ExecutionSummary } from '@core/data/ports/execution-records.port';
import type { PlanExecution, AssetEvidence, DetailedTestCase } from '@shared/models/hu-data.model';
import { SessionService } from '@core/auth/session.service';
import { type ApiErrorLike, asApiError } from '@shared/utils/error-message';
import { EvidenceImageStore } from './evidence-image-store';
import {
  compactExecutionForStorage,
  createPlanExecution,
  executionStats,
  rowToExecution,
} from './execution-record.utils';

/**
 * Servicio que almacena las ejecuciones de plan en Supabase:
 * - Metadatos (PlanExecution) → tabla `plan_executions` (JSONB)
 * - Imágenes/CSV de evidencia → bucket `execution-evidence` (Storage)
 *
 * Mantiene la MISMA API pública que el antiguo ExecutionStorageService
 * basado en IndexedDB para ser un drop-in replacement.
 *
 * Optimizaciones:
 * - Compresión WebP (calidad 0.85) antes de subir imágenes
 * - Caché en memoria para imágenes ya descargadas
 * - Debounce en saveExecution() para agrupar escrituras rápidas
 * - Upload/delete paralelo con throttle (máx 3 concurrentes)
 */
@Injectable({
  providedIn: 'root',
})
export class ExecutionStorageService {
  private readonly evidence = inject(EvidenceStoragePort);
  private readonly records = inject(ExecutionRecordsPort);
  private readonly session = inject(SessionService);

  private readonly images = new EvidenceImageStore(this.evidence, () => this.getCurrentUserId());

  /** Cached user ID to avoid repeated getUser() calls that trigger NavigatorLock errors */
  private cachedUserId: string | null = null;

  /** Debounce para saveExecution: executionId → timeoutId */
  private saveDebounceMap = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingSaves = new Map<
    string,
    { execution: PlanExecution; resolve: () => void; reject: (e: unknown) => void }[]
  >();

  constructor() {
    this.session.onChange((event, userId) => {
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        this.cachedUserId = userId;
        this.images.reset();
      }
    });
  }

  private async getCurrentUserId(): Promise<string> {
    if (this.cachedUserId) {
      return this.cachedUserId;
    }

    const userId = await this.session.currentUserId();
    if (userId) {
      this.cachedUserId = userId;
      return userId;
    }

    throw new Error('No hay usuario autenticado.');
  }

  // ════════════════════════════════════════════════════════════
  // EJECUCIONES (tabla plan_executions)
  // ════════════════════════════════════════════════════════════

  /**
   * Detecta errores de red/timeout (típicos en planes gratuitos con payloads grandes
   * o cuando el proyecto Supabase está "frío"): `TypeError: Failed to fetch`,
   * `ERR_TIMED_OUT`, `NetworkError`, `AbortError`, etc.
   */
  private isNetworkError(caught: unknown): boolean {
    if (!caught) return false;
    const error = asApiError(caught);
    const msg = `${error.message || ''} ${error.details || ''} ${error.name || ''}`.toLowerCase();
    return (
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('network error') ||
      msg.includes('err_timed_out') ||
      msg.includes('timeout') ||
      msg.includes('aborted') ||
      msg.includes('load failed')
    );
  }

  private isAuthError(caught: unknown): boolean {
    if (!caught) return false;
    const error = asApiError(caught);
    return (
      error.code === '403' ||
      error.code === '401' ||
      error.code === 'PGRST301' ||
      !!error.message?.includes('violates row-level security policy')
    );
  }

  /**
   * Ejecuta una consulta a Supabase con reintento automático en caso de:
   * - error 403/401 (token expirado) → refresca sesión y reintenta
   * - error de red/timeout → reintenta con backoff exponencial
   */
  private async withRetry<T>(
    operation: () => Promise<{ data: T | null; error: unknown }>,
    maxNetworkRetries = 3,
  ): Promise<{ data: T | null; error: ApiErrorLike | null }> {
    const run = async (): Promise<{ data: T | null; error: ApiErrorLike | null }> => {
      try {
        const { data, error } = await operation();
        return { data, error: error as ApiErrorLike | null };
      } catch (e: unknown) {
        // supabase-js normalmente no lanza, pero el fetch puede fallar antes de entrar
        return { data: null, error: e as ApiErrorLike };
      }
    };

    let result = await run();

    if (this.isAuthError(result.error)) {
      console.warn('⚠️ Error de autenticación detectado (403/401). Forzando refresh de token y reintentando...');
      try {
        await this.session.refresh();
      } catch {
        /* noop */
      }
      this.cachedUserId = null; // Invalidar caché
      result = await run();
    }

    // Reintentos por errores de red / timeout con backoff exponencial
    let attempt = 0;
    while (this.isNetworkError(result.error) && attempt < maxNetworkRetries) {
      const delay = 800 * Math.pow(2, attempt); // 800ms, 1.6s, 3.2s
      console.warn(
        `⚠️ Error de red con Supabase (intento ${attempt + 1}/${maxNetworkRetries}). Reintentando en ${delay}ms...`,
        result.error?.message,
      );
      await new Promise((r) => setTimeout(r, delay));
      result = await run();
      attempt++;
    }

    return result;
  }

  /**
   * Ejecuciones del usuario (o de una HU) solo con el estado de sus escenarios, para las listas.
   * Lanza el error si la base de datos falla.
   */
  async getExecutionSummaries(huId?: string): Promise<ExecutionSummary[]> {
    const { data, error } = await this.withRetry(async () => {
      const userId = await this.getCurrentUserId();
      return await this.records.listSummaries(userId, huId);
    });

    if (error) {
      console.error('❌ Error al obtener ejecuciones:', error);
      throw error;
    }

    return data || [];
  }

  /**
   * Obtiene una ejecución específica por ID.
   *
   * @param options.throwOnError Si es true, propaga el error real (red/timeout/permisos)
   *        en lugar de devolver `null`. Evita mensajes engañosos del tipo
   *        "No se encontró la ejecución" cuando en realidad falló la red.
   */
  async getExecution(executionId: string, options: { throwOnError?: boolean } = {}): Promise<PlanExecution | null> {
    const { data, error } = await this.withRetry(async () => {
      const userId = await this.getCurrentUserId();
      return await this.records.get(executionId, userId);
    });

    if (error) {
      console.error('❌ Error al obtener ejecución:', error);
      if (options.throwOnError) {
        if (this.isNetworkError(error)) {
          throw new Error(
            'No se pudo conectar con la base de datos (tiempo de espera agotado). ' +
              'La ejecucion puede ser muy pesada o la conexion es inestable. Intentalo nuevamente en unos segundos.',
          );
        }
        throw new Error(error.message || 'Error al obtener la ejecucion desde la base de datos.');
      }
      return null;
    }

    return data ? rowToExecution(data) : null;
  }

  /**
   * Obtiene todas las ejecuciones de una HU específica
   */
  async getExecutionsByHU(huId: string): Promise<PlanExecution[]> {
    const { data, error } = await this.withRetry(async () => {
      const userId = await this.getCurrentUserId();
      return await this.records.listByUser(userId, huId);
    });

    if (error) {
      console.error('❌ Error al obtener ejecuciones por HU:', error);
      return [];
    }

    return (data || []).map((row) => rowToExecution(row));
  }

  /**
   * Guarda o actualiza una ejecución (con debounce de 500ms)
   */
  async saveExecution(execution: PlanExecution): Promise<void> {
    // Deep-clone at call time to avoid debounce saving a mutated reference
    const snapshot: PlanExecution = JSON.parse(JSON.stringify(execution));

    return new Promise<void>((resolve, reject) => {
      // Acumular promises pendientes
      if (!this.pendingSaves.has(snapshot.id)) {
        this.pendingSaves.set(snapshot.id, []);
      }
      this.pendingSaves.get(snapshot.id)!.push({ execution: snapshot, resolve, reject });

      // Cancelar debounce anterior
      if (this.saveDebounceMap.has(snapshot.id)) {
        clearTimeout(this.saveDebounceMap.get(snapshot.id));
      }

      // Programar escritura con debounce
      const timeoutId = setTimeout(async () => {
        this.saveDebounceMap.delete(snapshot.id);
        const pending = this.pendingSaves.get(snapshot.id) || [];
        this.pendingSaves.delete(snapshot.id);

        // Tomar la última ejecución (más actualizada)
        const latest = pending[pending.length - 1].execution;

        try {
          await this.doSaveExecution(latest);
          pending.forEach((p) => p.resolve());
        } catch (err) {
          pending.forEach((p) => p.reject(err));
        }
      }, 500);

      this.saveDebounceMap.set(snapshot.id, timeoutId);
    });
  }

  /**
   * Guarda inmediatamente sin debounce. Útil para acciones críticas como eliminar
   * o cambios de título donde se requiere persistencia inmediata ante recargas.
   */
  async saveExecutionNow(execution: PlanExecution): Promise<void> {
    const snapshot: PlanExecution = JSON.parse(JSON.stringify(execution));

    // Cancelar cualquier guardado pendiente para esta ejecución
    if (this.saveDebounceMap.has(snapshot.id)) {
      clearTimeout(this.saveDebounceMap.get(snapshot.id));
      this.saveDebounceMap.delete(snapshot.id);
      this.pendingSaves.delete(snapshot.id);
    }

    return this.doSaveExecution(snapshot);
  }

  private async doSaveExecution(execution: PlanExecution): Promise<void> {
    const compactExecution = compactExecutionForStorage(execution);

    const { error } = await this.withRetry(async () => {
      const userId = await this.getCurrentUserId();
      return await this.records.upsert({
        id: execution.id,
        user_id: userId,
        hu_id: execution.huId,
        hu_title: execution.huTitle,
        execution_data: compactExecution,
        updated_at: new Date().toISOString(),
      });
    });

    if (error) {
      console.error('❌ Error al guardar ejecución:', error);
      throw error;
    }
  }

  /**
   * Elimina una ejecución y todos sus archivos de evidencia del bucket
   */
  async deleteExecution(executionId: string): Promise<void> {
    try {
      const userId = await this.getCurrentUserId();

      // 1. Eliminar carpeta entera del bucket
      await this.images.deleteFolder(`${userId}/${executionId}`);

      // 2. Eliminar registro de la tabla
      const { error } = await this.withRetry(async () => {
        const currentUserId = await this.getCurrentUserId();
        return await this.records.delete(executionId, currentUserId);
      });

      if (error) {
        console.error('❌ Error al eliminar ejecución:', error);
        throw error;
      }
    } catch (error) {
      console.error('Error al eliminar ejecución:', error);
      throw new Error('No se pudo eliminar la ejecución por completo.');
    }
  }

  // ════════════════════════════════════════════════════════════
  // IMÁGENES/EVIDENCIAS (bucket execution-evidence)
  // ════════════════════════════════════════════════════════════

  /** Guarda una imagen/CSV de evidencia (las imágenes se comprimen a WebP antes de subir). */
  saveImage(image: AssetEvidence): Promise<void> {
    return this.images.saveImage(image);
  }

  /** Imagen ya cacheada en memoria, sin petición de red. */
  getCachedImage(imageId: string): AssetEvidence | null {
    return this.images.getCachedImage(imageId);
  }

  /** Construye una sola vez el índice de rutas del bucket. */
  buildStorageIndex(): Promise<void> {
    return this.images.buildStorageIndex();
  }

  invalidateStorageIndex(): void {
    this.images.invalidateStorageIndex();
  }

  /** Descarga solo las evidencias de un paso. */
  hydrateStepEvidence(stepEvidences: AssetEvidence[]): Promise<AssetEvidence[]> {
    return this.images.hydrateStepEvidence(stepEvidences);
  }

  /** Descarga todas las evidencias de una ejecución (la modifica en el sitio). */
  hydrateAllEvidence(
    execution: PlanExecution,
    opts?: { onProgress?: (current: number, total: number) => void; maxConcurrent?: number },
  ): Promise<void> {
    return this.images.hydrateAllEvidence(execution, opts);
  }

  /** Obtiene una imagen/CSV por ID desde caché o Storage. */
  getImage(imageId: string): Promise<AssetEvidence | null> {
    return this.images.getImage(imageId);
  }

  /** Elimina una imagen del Storage y la caché. */
  deleteImage(imageId: string): Promise<void> {
    return this.images.deleteImage(imageId);
  }

  /** Limpia evidencias huérfanas. */
  cleanupOrphanedImages(evidenceIds: string[]): Promise<void> {
    return this.images.cleanupOrphanedImages(evidenceIds);
  }

  /** Ejecución activa: carpeta a la que se suben las imágenes. */
  setActiveExecutionId(executionId: string): void {
    this.images.setActiveExecutionId(executionId);
  }

  /** Crea una nueva ejecución de plan. */
  createPlanExecution(huId: string, huTitle: string, testCases: DetailedTestCase[]): PlanExecution {
    return createPlanExecution(huId, huTitle, testCases);
  }

  /** Obtiene estadísticas de una ejecución. */
  async getExecutionStats(executionId: string) {
    const execution = await this.getExecution(executionId);
    return execution ? executionStats(execution) : null;
  }

  /**
   * Obtiene todas las imágenes del usuario (para exportación).
   * Se basa en la caché local + descarga las que falten.
   */
  async getAllImages(): Promise<AssetEvidence[]> {
    return this.images.cachedImages();
  }

  /**
   * Obtiene imágenes de un paso específico desde la caché
   */
  async getStepImages(stepId: string): Promise<AssetEvidence[]> {
    return this.images.cachedImages().filter((img) => img.stepId === stepId);
  }

  // ════════════════════════════════════════════════════════════
  // ESTADO Y LIMPIEZA
  // ════════════════════════════════════════════════════════════

  /**
   * Actualiza el estado de un paso
   */
  async updateStepStatus(
    executionId: string,
    testCaseId: string,
    stepId: string,
    status: 'pending' | 'in-progress' | 'completed' | 'failed',
  ): Promise<void> {
    const execution = await this.getExecution(executionId);
    if (!execution) return;

    const testCase = execution.testCases.find((tc) => tc.testCaseId === testCaseId);
    if (!testCase) return;

    const step = testCase.steps.find((s) => s.stepId === stepId);
    if (step) {
      step.status = status;
      execution.updatedAt = Date.now();
      await this.saveExecution(execution);
    }
  }

  /**
   * Limpia todas las ejecuciones del usuario
   */
  async clearAllExecutions(): Promise<void> {
    const userId = await this.getCurrentUserId();

    // Borrar todos los archivos del bucket del usuario
    await this.images.deleteFolder(userId);

    // Borrar todos los registros
    const { error } = await this.records.deleteAll(userId);

    if (error) {
      console.error('Error limpiando ejecuciones:', error);
    }

    this.images.clearCache();
  }
}
