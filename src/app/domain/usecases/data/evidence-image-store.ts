import type { EvidenceStorageGateway } from '@domain/models/evidence-storage/gateway/evidence-storage.gateway';
import type { AssetEvidence, PlanExecution } from '@domain/models/hu-data.model';
import { blobToDataURL, compressToWebP, dataURLtoBlob, runWithThrottle } from './evidence-blob.utils';
import { logError, logWarning } from '@shared/utils/log-error';

const MAX_CONCURRENT_UPLOADS = 3;
/** Tiempo durante el que una evidencia que no está en ninguna carpeta se da por perdida. */
const ALL_FOLDERS_TRUST_MS = 2 * 60 * 1000;

/** Imágenes y CSV de evidencia: subida, descarga, caché en memoria y rutas del bucket (`usuario/ejecución/archivo`). */
export class EvidenceImageStore {
  /** Caché en memoria: imageId → AssetEvidence con base64 */
  private imageCache = new Map<string, AssetEvidence>();

  /** imageId → ruta, de las carpetas ya listadas y de lo que se ha subido. */
  private readonly paths = new Map<string, string>();
  /** Carpetas de ejecuciones listadas, o listándose. */
  private readonly folders = new Map<string, Promise<void>>();
  private allFolders: { listing: Promise<void>; at: number } | null = null;

  /**
   * Mantiene un ID de ejecución activo en el servicio para resolver
   * a qué carpeta subir las imágenes.
   */
  private _activeExecutionId: string = '';

  constructor(
    private readonly evidence: EvidenceStorageGateway,
    private readonly getCurrentUserId: () => Promise<string>,
  ) {}

  /** Cambio de sesión: olvida la caché y el índice del usuario anterior. */
  reset(): void {
    this.imageCache.clear();
    this.paths.clear();
    this.folders.clear();
    this.allFolders = null;
  }

  /**
   * Guarda una imagen/CSV de evidencia en Supabase Storage.
   * Las imágenes se comprimen a WebP antes de subir.
   */
  async saveImage(image: AssetEvidence, targetExecutionId?: string): Promise<void> {
    if (!image.id) return;

    const userId = await this.getCurrentUserId();

    // Determinar el executionId desde el path del stepId o el contexto
    const executionId = targetExecutionId || this.extractExecutionIdFromContext(image);

    const filePath =
      image.type === 'csv'
        ? await this.saveCsvEvidence(userId, executionId, image)
        : await this.saveImageEvidence(userId, executionId, image);

    this.imageCache.set(image.id, { ...image });
    if (filePath) this.paths.set(image.id, filePath);
  }

  /**
   * Devuelve una imagen ya cacheada en memoria sin hacer petición de red.
   */
  getCachedImage(imageId: string): AssetEvidence | null {
    return this.imageCache.get(imageId) ?? null;
  }

  /** Anota las evidencias de la carpeta de una ejecución: una sola petición, aunque se pida varias veces. */
  indexExecution(executionId: string): Promise<void> {
    let listing = this.folders.get(executionId);
    if (!listing) {
      listing = this.listFolder(executionId).catch((error) => {
        this.folders.delete(executionId);
        logWarning('No se pudieron listar las evidencias de la ejecución', error);
      });
      this.folders.set(executionId, listing);
    }
    return listing;
  }

  private async listFolder(name: string): Promise<void> {
    const folder = `${await this.getCurrentUserId()}/${name}`;
    const { data, error } = await this.evidence.list(folder, { limit: 1000 });
    if (error) throw error;
    for (const file of data ?? []) {
      if (!file.name || file.name.endsWith('.meta.json')) continue;
      this.paths.set(file.name.split('.')[0], `${folder}/${file.name}`);
    }
  }

  /** Lista las carpetas de todas las ejecuciones. Es una petición por carpeta: solo si no hay otro remedio. */
  private indexAllFolders(): Promise<void> {
    if (!this.allFolders || Date.now() - this.allFolders.at > ALL_FOLDERS_TRUST_MS) {
      this.allFolders = { listing: this.listAllFolders(), at: Date.now() };
    }
    return this.allFolders.listing;
  }

  private async listAllFolders(): Promise<void> {
    try {
      const { data, error } = await this.evidence.list(await this.getCurrentUserId(), { limit: 200 });
      if (error) throw error;
      const names = (data ?? []).map((folder) => folder.name).filter(Boolean);
      await Promise.all(
        names.map((name) =>
          this.listFolder(name).catch((e) => logWarning('No se pudo listar una carpeta de evidencias', e)),
        ),
      );
    } catch (error) {
      this.allFolders = null;
      logWarning('No se pudieron listar las carpetas de evidencias', error);
    }
  }

  /** Ruta de una evidencia: casi siempre está en la carpeta de la ejecución abierta. */
  private async resolveStoragePath(imageId: string): Promise<string | null> {
    if (!this.paths.has(imageId) && this._activeExecutionId) await this.indexExecution(this._activeExecutionId);
    if (!this.paths.has(imageId)) await this.indexAllFolders();
    return this.paths.get(imageId) ?? null;
  }

  /**
   * Hidrata SOLO las evidencias de un paso concreto.
   */
  async hydrateStepEvidence(stepEvidences: AssetEvidence[]): Promise<AssetEvidence[]> {
    if (!stepEvidences?.length) return stepEvidences;

    const pending = stepEvidences.filter((ev) => ev.id && !this.imageCache.has(ev.id));
    if (pending.length === 0) {
      // All cached — just reassign
      return stepEvidences.map((ev) =>
        this.imageCache.get(ev.id) ? { ...ev, ...this.imageCache.get(ev.id)!, stepId: ev.stepId } : ev,
      );
    }

    await Promise.all(pending.map((ev) => this.getImage(ev.id).catch(() => {})));

    return stepEvidences.map((ev) => {
      const cached = this.imageCache.get(ev.id);
      return cached ? { ...ev, ...cached, stepId: ev.stepId } : ev;
    });
  }

  /**
   * Obtiene una imagen/CSV por ID desde caché o Storage
   */
  async getImage(imageId: string): Promise<AssetEvidence | null> {
    // 1. Revisar caché en memoria
    if (this.imageCache.has(imageId)) {
      return this.imageCache.get(imageId)!;
    }

    // 2. Buscar en Storage
    try {
      const filePath = await this.resolveStoragePath(imageId);
      if (!filePath) return null;
      const asset = filePath.endsWith('.json')
        ? await this.downloadTable(filePath)
        : await this.downloadPhoto(imageId, filePath);
      if (asset) this.imageCache.set(imageId, asset);
      return asset;
    } catch (err) {
      logError('Error al obtener imagen desde Storage', err);
      return null;
    }
  }

  private async downloadTable(filePath: string): Promise<AssetEvidence | null> {
    const { data, error } = await this.evidence.download(filePath);
    return error || !data ? null : (JSON.parse(await data.text()) as AssetEvidence);
  }

  /** La imagen y sus datos (`.meta.json`) se descargan a la vez; si no hay datos, basta con la imagen. */
  private async downloadPhoto(imageId: string, filePath: string): Promise<AssetEvidence | null> {
    const [{ data, error }, meta] = await Promise.all([
      this.evidence.download(filePath),
      this.downloadMeta(filePath.replace(/\.(webp|png|jpe?g)$/i, '.meta.json')),
    ]);
    if (error || !data) return null;
    const base64 = await blobToDataURL(data);
    return {
      id: imageId,
      stepId: '',
      fileName: filePath.split('/').pop() || '',
      type: 'image',
      originalBase64: base64,
      timestamp: Date.now(),
      ...meta,
      base64Data: base64,
    };
  }

  private async downloadMeta(metaPath: string): Promise<Partial<AssetEvidence>> {
    try {
      const { data } = await this.evidence.download(metaPath);
      return data ? (JSON.parse(await data.text()) as Partial<AssetEvidence>) : {};
    } catch {
      return {};
    }
  }

  /**
   * Elimina una imagen del Storage y la caché
   */
  async deleteImage(imageId: string): Promise<void> {
    try {
      const filePath = await this.resolveStoragePath(imageId);

      if (filePath) {
        // Borrar imagen + metadata asociada
        const metaPath = filePath.replace(/\.(webp|png|jpe?g|json)$/i, '.meta.json');
        const filesToDelete = [filePath];
        if (!filePath.endsWith('.json') && !filePath.endsWith('.meta.json')) {
          filesToDelete.push(metaPath);
        }

        await this.evidence.remove(filesToDelete);
      }

      this.imageCache.delete(imageId);
      this.paths.delete(imageId);
    } catch (err) {
      logError('Error al eliminar imagen', err);
    }
  }

  /**
   * Limpia evidencias huérfanas
   */
  async cleanupOrphanedImages(evidenceIds: string[]): Promise<void> {
    if (!evidenceIds || evidenceIds.length === 0) return;

    await runWithThrottle(
      evidenceIds.map((id) => () => this.deleteImage(id)),
      MAX_CONCURRENT_UPLOADS,
    );
  }

  /**
   * Hidrata TODAS las evidencias de una ejecución descargándolas de Storage.
   * Se usa al abrir la vista de ejecución para tener todas las imágenes lisas.
   *
   * @param execution - La ejecución a hidratar (mutada in-place).
   * @param opts.onProgress - Callback (current, total) invocado tras cada descarga.
   * @param opts.maxConcurrent - Concurrencia máxima (default 6 para hidratación masiva).
   */
  async hydrateAllEvidence(
    execution: PlanExecution,
    opts?: { onProgress?: (current: number, total: number) => void; maxConcurrent?: number },
  ): Promise<void> {
    const onProgress = opts?.onProgress;
    const maxConcurrent = opts?.maxConcurrent ?? 6;

    // 1) Recolectar evidencias a descargar y mapear evidencia → step para reasignación
    type EvSlot = { tcIdx: number; stepIdx: number; evIdx: number };
    const pending: { id: string; slot: EvSlot }[] = [];

    for (let ti = 0; ti < execution.testCases.length; ti++) {
      const steps = execution.testCases[ti].steps;
      for (let si = 0; si < steps.length; si++) {
        const evs = steps[si].evidences || [];
        for (let ei = 0; ei < evs.length; ei++) {
          const ev = evs[ei];
          if (ev && ev.id && !this.imageCache.has(ev.id)) {
            pending.push({ id: ev.id, slot: { tcIdx: ti, stepIdx: si, evIdx: ei } });
          }
        }
      }
    }

    if (pending.length === 0) return;

    // 2) Rutas de la carpeta de la ejecución
    await this.indexExecution(execution.id);

    // 3) Descargar en paralelo con throttle + progress
    let completed = 0;
    const total = pending.length;
    const tasks = pending.map((p) => async () => {
      await this.getImage(p.id).catch(() => {});
      completed++;
      onProgress?.(completed, total);
    });

    await runWithThrottle(tasks, maxConcurrent);

    // 4) Re-asignar base64 a cada evidencia (una sola pasada sobre los slots pendientes)
    for (const p of pending) {
      const step = execution.testCases[p.slot.tcIdx]?.steps[p.slot.stepIdx];
      if (!step) continue;
      const ev = step.evidences[p.slot.evIdx];
      if (!ev) continue;
      const cached = this.imageCache.get(ev.id);
      if (cached) {
        step.evidences[p.slot.evIdx] = {
          ...ev,
          ...cached,
          stepId: ev.stepId,
        };
      }
    }
  }

  setActiveExecutionId(executionId: string): void {
    this._activeExecutionId = executionId;
    // Al abrirla se vuelve a listar: pudo recibir evidencias desde otro equipo.
    this.folders.delete(executionId);
  }

  private extractExecutionIdFromContext(_image: AssetEvidence): string {
    // Usar el execution ID activo si está configurado
    if (this._activeExecutionId) {
      return this._activeExecutionId;
    }
    // Fallback: usar un prefijo genérico
    return 'unassigned';
  }

  private async saveImageEvidence(userId: string, executionId: string, image: AssetEvidence): Promise<string | null> {
    if (!image.base64Data) return null;

    // Comprimir a WebP si es posible
    let fileBlob: Blob;
    let extension: string;

    try {
      fileBlob = await compressToWebP(image.base64Data);
      extension = 'webp';
    } catch {
      // Fallback: subir como está (png/jpeg)
      fileBlob = dataURLtoBlob(image.base64Data);
      extension = image.base64Data.includes('image/png') ? 'png' : 'jpeg';
    }

    const filePath = `${userId}/${executionId}/${image.id}.${extension}`;

    const { error } = await this.evidence.upload(filePath, fileBlob, {
      cacheControl: '3600',
      upsert: true,
      contentType: `image/${extension}`,
    });

    if (error) {
      logError('Error al subir imagen', error);
      throw error;
    }

    // Guardar metadata por separado (sin base64)
    const meta: Partial<AssetEvidence> = {
      id: image.id,
      stepId: image.stepId,
      fileName: image.fileName,
      type: image.type,
      editorStateJson: image.editorStateJson,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      timestamp: image.timestamp,
    };

    const metaPath = `${userId}/${executionId}/${image.id}.meta.json`;
    const metaBlob = new Blob([JSON.stringify(meta)], { type: 'application/json' });

    await this.evidence.upload(metaPath, metaBlob, {
      cacheControl: '3600',
      upsert: true,
      contentType: 'application/json',
    });

    return filePath;
  }

  private async saveCsvEvidence(userId: string, executionId: string, asset: AssetEvidence): Promise<string | null> {
    if (!asset.tabularData) return null;
    const filePath = `${userId}/${executionId}/${asset.id}.json`;

    // Serializar todo el asset (sin base64, porque CSV no tiene)
    const serialized: unknown = {
      id: asset.id,
      stepId: asset.stepId,
      fileName: asset.fileName,
      type: asset.type,
      tabularData: asset.tabularData,
      rowColors: asset.rowColors,
      tableFormat: asset.tableFormat,
      csvConfig: asset.csvConfig,
      timestamp: asset.timestamp,
    };

    const blob = new Blob([JSON.stringify(serialized)], { type: 'application/json' });

    const { error } = await this.evidence.upload(filePath, blob, {
      cacheControl: '3600',
      upsert: true,
      contentType: 'application/json',
    });

    if (error) {
      logError('Error al subir CSV', error);
      throw error;
    }

    return filePath;
  }

  /**
   * Elimina todos los archivos de una carpeta en el bucket
   */
  async deleteFolder(folderPath: string): Promise<void> {
    try {
      const { data: files } = await this.evidence.list(folderPath, { limit: 1000 });

      if (!files || files.length === 0) return;

      // Puede haber subcarpetas
      for (const item of files) {
        if (item.id === null) {
          // Es una carpeta → recursión
          await this.deleteFolder(`${folderPath}/${item.name}`);
        }
      }

      const filePaths = files.filter((f) => f.id !== null).map((f) => `${folderPath}/${f.name}`);

      if (filePaths.length > 0) {
        await this.evidence.remove(filePaths);
      }
    } catch (err) {
      logError('Error eliminando carpeta de Storage', err);
    }
  }
}
