import type { EvidenceStoragePort } from '@core/data/ports/evidence-storage.port';
import type { AssetEvidence, PlanExecution } from '@shared/models/hu-data.model';
import { blobToDataURL, compressToWebP, dataURLtoBlob, runWithThrottle } from './evidence-blob.utils';

const MAX_CONCURRENT_UPLOADS = 3;
/** Tiempo durante el cual un fallo en el índice se da por definitivo. */
const STORAGE_INDEX_TRUST_MS = 2 * 60 * 1000;

/** Imágenes y CSV de evidencia: subida, descarga, caché en memoria e índice de rutas del bucket. */
export class EvidenceImageStore {
  /** Caché en memoria: imageId → AssetEvidence con base64 */
  private imageCache = new Map<string, AssetEvidence>();

  /**
   * Índice de rutas en Storage: imageId → ruta completa (userId/execId/file.webp)
   * Se construye UNA sola vez por sesión y evita re-listar carpetas repetidamente.
   */
  private storageIndex = new Map<string, string>();
  private storageIndexBuilt = false;
  private storageIndexBuiltAt = 0;
  private storageIndexPromise: Promise<void> | null = null;

  /**
   * Mantiene un ID de ejecución activo en el servicio para resolver
   * a qué carpeta subir las imágenes.
   */
  private _activeExecutionId: string = '';

  constructor(
    private readonly evidence: EvidenceStoragePort,
    private readonly getCurrentUserId: () => Promise<string>,
  ) {}

  /** Cambio de sesión: olvida la caché y el índice del usuario anterior. */
  reset(): void {
    this.imageCache.clear();
    this.storageIndex.clear();
    this.storageIndexBuilt = false;
    this.storageIndexPromise = null;
  }

  clearCache(): void {
    this.imageCache.clear();
  }

  cachedImages(): AssetEvidence[] {
    return Array.from(this.imageCache.values());
  }

  /**
   * Guarda una imagen/CSV de evidencia en Supabase Storage.
   * Las imágenes se comprimen a WebP antes de subir.
   */
  async saveImage(image: AssetEvidence): Promise<void> {
    if (!image.id) return;

    const userId = await this.getCurrentUserId();

    // Determinar el executionId desde el path del stepId o el contexto
    const executionId = this.extractExecutionIdFromContext(image);

    const filePath =
      image.type === 'csv'
        ? await this.saveCsvEvidence(userId, executionId, image)
        : await this.saveImageEvidence(userId, executionId, image);

    // Actualizar caché y registrar la ruta nueva en el índice. Antes se
    // invalidaba el índice completo, lo que obligaba a volver a listar todas
    // las carpetas del bucket tras cada subida.
    this.imageCache.set(image.id, { ...image });
    if (filePath) this.storageIndex.set(image.id, filePath);
  }

  /**
   * Devuelve una imagen ya cacheada en memoria sin hacer petición de red.
   */
  getCachedImage(imageId: string): AssetEvidence | null {
    return this.imageCache.get(imageId) ?? null;
  }

  /**
   * Construye el índice imageId→ruta listando el bucket UNA sola vez.
   * Todas las llamadas posteriores comparten la misma Promise para evitar
   * peticiones duplicadas si se invoca en paralelo.
   */
  async buildStorageIndex(): Promise<void> {
    if (this.storageIndexBuilt) return;
    if (this.storageIndexPromise) return this.storageIndexPromise;

    this.storageIndexPromise = (async () => {
      try {
        const userId = await this.getCurrentUserId();

        // 1 petición: lista carpetas de ejecución del usuario
        const { data: execFolders, error } = await this.evidence.list(userId, { limit: 200 });

        if (error || !execFolders) return;

        // 1 petición por carpeta (normalmente 1-5 carpetas)
        const folderListPromises = execFolders
          .filter((f) => f.name)
          .map(async (folder) => {
            const folderPath = `${userId}/${folder.name}`;
            const { data: files } = await this.evidence.list(folderPath, { limit: 1000 });

            if (!files) return;
            for (const file of files) {
              if (!file.name || file.name.endsWith('.meta.json')) continue;
              // Extraer imageId del nombre de archivo (formato: imageId.ext)
              const dotIdx = file.name.indexOf('.');
              const imgId = dotIdx > 0 ? file.name.substring(0, dotIdx) : file.name;
              this.storageIndex.set(imgId, `${folderPath}/${file.name}`);
            }
          });

        await Promise.all(folderListPromises);
        this.storageIndexBuilt = true;
        this.storageIndexBuiltAt = Date.now();
      } catch (e) {
        console.warn('buildStorageIndex error:', e);
      } finally {
        this.storageIndexPromise = null;
      }
    })();

    return this.storageIndexPromise;
  }

  /**
   * Invalida el índice (llamar después de subir/eliminar imágenes).
   */
  invalidateStorageIndex(): void {
    this.storageIndex.clear();
    this.storageIndexBuilt = false;
    this.storageIndexBuiltAt = 0;
  }

  /**
   * Ruta de una evidencia en Storage. Si el índice se construyó hace poco, ya
   * contiene todas las carpetas del usuario y un fallo significa que el archivo
   * no existe: así se evita volver a listar todas las carpetas por cada imagen
   * que falta (era la consulta más costosa en la base de datos). Con un índice
   * más viejo se hace la búsqueda completa por si otra sesión subió archivos.
   */
  private async resolveStoragePath(userId: string, imageId: string): Promise<string | null> {
    const indexed = this.storageIndex.get(imageId);
    if (indexed) return indexed;
    const indexIsFresh = this.storageIndexBuilt && Date.now() - this.storageIndexBuiltAt < STORAGE_INDEX_TRUST_MS;
    if (indexIsFresh) return null;
    const found = await this.findFileInStorage(userId, imageId);
    if (found) this.storageIndex.set(imageId, found);
    return found;
  }

  /**
   * Hidrata SOLO las evidencias de un paso concreto.
   * Usa el índice para evitar re-listar carpetas.
   * Ideal para lazy load paso a paso.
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

    // Ensure index is built before downloading
    await this.buildStorageIndex();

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

    // 2. Resolver ruta desde el índice (evita re-listar carpetas)
    await this.buildStorageIndex();

    // 3. Buscar en Storage
    try {
      const userId = await this.getCurrentUserId();
      const filePath = await this.resolveStoragePath(userId, imageId);

      if (!filePath) return null;

      const { data, error } = await this.evidence.download(filePath);

      if (error || !data) return null;

      const isJson = filePath.endsWith('.json');

      if (isJson) {
        const text = await data.text();
        const asset: AssetEvidence = JSON.parse(text);
        this.imageCache.set(imageId, asset);
        return asset;
      } else {
        // Imagen → convertir Blob a data URL
        const base64 = await blobToDataURL(data);
        const asset: AssetEvidence = {
          id: imageId,
          stepId: '',
          fileName: filePath.split('/').pop() || '',
          type: 'image',
          base64Data: base64,
          originalBase64: base64,
          timestamp: Date.now(),
        };

        // Intentar cargar metadata JSON adicional si existe
        const metaPath = filePath.replace(/\.(webp|png|jpe?g)$/i, '.meta.json');
        try {
          const { data: metaBlob } = await this.evidence.download(metaPath);

          if (metaBlob) {
            const metaText = await metaBlob.text();
            const meta = JSON.parse(metaText);
            Object.assign(asset, meta);
            asset.base64Data = base64;
          }
        } catch {
          // No metadata file — that's fine
        }

        this.imageCache.set(imageId, asset);
        return asset;
      }
    } catch (err) {
      console.error('Error al obtener imagen desde Storage:', err);
      return null;
    }
  }

  /**
   * Elimina una imagen del Storage y la caché
   */
  async deleteImage(imageId: string): Promise<void> {
    try {
      const userId = await this.getCurrentUserId();
      // Use index first to avoid re-listing folders
      await this.buildStorageIndex();
      const filePath = await this.resolveStoragePath(userId, imageId);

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
      this.storageIndex.delete(imageId);
    } catch (err) {
      console.error('Error al eliminar imagen:', err);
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

    // 2) Asegurar índice construido una sola vez
    await this.buildStorageIndex();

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
      console.error('❌ Error al subir imagen:', error);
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
      console.error('❌ Error al subir CSV:', error);
      throw error;
    }

    return filePath;
  }

  /**
   * Busca un archivo en el bucket del usuario por su ID (prefijo de nombre)
   */
  private async findFileInStorage(userId: string, imageId: string): Promise<string | null> {
    try {
      // Listar todas las carpetas de ejecución del usuario
      const { data: execFolders, error } = await this.evidence.list(userId, { limit: 100 });

      if (error || !execFolders) return null;

      // Buscar en cada carpeta de ejecución
      for (const folder of execFolders) {
        if (!folder.name) continue;

        const folderPath = `${userId}/${folder.name}`;
        const { data: files } = await this.evidence.list(folderPath, { limit: 200 });

        if (!files) continue;

        // Buscar archivos que comiencen con el imageId (sin extensión)
        const match = files.find((f) => f.name.startsWith(imageId + '.') && !f.name.endsWith('.meta.json'));

        if (match) {
          return `${folderPath}/${match.name}`;
        }
      }

      return null;
    } catch {
      return null;
    }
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
      console.error('Error eliminando carpeta de Storage:', err);
    }
  }
}
