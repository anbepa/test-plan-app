import { Injectable, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { AssetEvidence } from '@domain/models/hu-data.model';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { readCsvTable } from '@shared/utils/csv-table';
import type { ExcelFile, ExcelTable } from '@shared/utils/excel-table';
import { imageSize, readDataUrl, readText } from '@shared/utils/files';
import { logError, logWarning } from '@shared/utils/log-error';
import { DeletionStore } from './deletion.store';
import { ExecutionStore } from './execution.store';
import { hasContent } from './execution.utils';

interface MenuPosition {
  top: number;
  left: number;
}

/** Evidencias del paso activo: subir, pegar, describir, ver, editar y eliminar. */
@Injectable()
export class EvidenceStore {
  private readonly exec = inject(ExecutionStore);
  private readonly deletion = inject(DeletionStore);
  private readonly storage = inject(ExecutionStorageService);
  private readonly toast = inject(ToastService);

  /** Aviso de espera a pantalla completa; `null` si no hay nada en curso. */
  readonly busyText = signal<string | null>(null);
  readonly uploadMenu = signal<MenuPosition | null>(null);
  readonly reportSettings = signal<MenuPosition | null>(null);

  /** Evidencia cuya descripción se escribe en la galería. */
  readonly describingId = signal<string | null>(null);
  readonly preview = signal<AssetEvidence | null>(null);
  readonly imageInEditor = signal<AssetEvidence | null>(null);
  readonly imageDescription = signal('');
  readonly tableInEditor = signal<AssetEvidence | null>(null);
  /** Excel con varias hojas: el usuario elige cuál cargar. */
  readonly sheetChoice = signal<{ fileName: string; excel: ExcelFile } | null>(null);

  // ── Menús ──

  toggleUploadMenu(event: MouseEvent): void {
    const position = below(event);
    this.uploadMenu.update((menu) => (menu ? null : position));
    this.reportSettings.set(null);
  }

  toggleReportSettings(event: MouseEvent): void {
    const position = below(event);
    this.reportSettings.update((menu) => (menu ? null : position));
    this.uploadMenu.set(null);
  }

  /** Columnas y filas con las que el reporte organiza las evidencias del paso (de 1 a 10). */
  async setReportGrid(columns: unknown, rows: unknown): Promise<void> {
    if (!this.exec.currentStep()) return;
    const clamp = (value: unknown) => Math.min(10, Math.max(1, Number(value) || 1));
    this.exec.patchCurrentStep({ evidenceColumns: clamp(columns), evidenceRows: clamp(rows) });
    await this.exec.saveProgress();
  }

  // ── Subir ──

  async uploadImage(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    await this.whileBusy('Leyendo archivo... por favor espera', async () => {
      try {
        await this.addImage(await readDataUrl(file));
      } catch (error) {
        logError('Error al leer la imagen', error);
        this.toast.error('Error al leer el archivo');
      }
    });
    input.value = '';
  }

  async pasteImage(): Promise<void> {
    if (!navigator?.clipboard?.read) {
      this.toast.warning('Tu navegador no soporta pegar imágenes desde portapapeles');
      return;
    }
    await this.whileBusy('Obteniendo imagen del portapapeles... por favor espera', async () => {
      try {
        const image = await imageInClipboard();
        if (image) await this.addImage(await readDataUrl(image));
        else this.toast.warning('No se encontró ninguna imagen en el portapapeles');
      } catch (error) {
        logWarning('No se pudo leer el portapapeles', error);
        this.toast.error('No se pudo leer el portapapeles. Verifica permisos del navegador');
      }
    });
  }

  /** Carga una tabla desde un CSV o un Excel; del Excel se conserva el formato. */
  async uploadTable(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file || !this.exec.currentStep()) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (extension === 'csv') await this.uploadCsv(file);
    else if (extension === 'xlsx' || extension === 'xlsm') await this.openExcel(file);
    else if (extension === 'xls') {
      this.toast.warning('Los archivos .xls no se pueden leer. Ábrelo en Excel y guárdalo como .xlsx');
    } else this.toast.warning('Por favor selecciona un archivo .csv o .xlsx');
    input.value = '';
  }

  private uploadCsv(file: File): Promise<void> {
    return this.whileBusy('Procesando archivo CSV... por favor espera', async () => {
      try {
        const tabularData = readCsvTable(await readText(file));
        await this.addTable(file.name, { tabularData, csvConfig: { hasHeader: true, delimiter: ',' } });
        this.toast.success('CSV cargado y listo para editar');
      } catch (error) {
        logError('Error al procesar el CSV', error);
        this.toast.error('Error al procesar el archivo CSV');
      }
    });
  }

  private openExcel(file: File): Promise<void> {
    return this.whileBusy('Leyendo el Excel... por favor espera', async () => {
      try {
        const { openExcel } = await import('@shared/utils/excel-table');
        const excel = await openExcel(await file.arrayBuffer());
        if (!excel.sheets.length) this.toast.warning('El archivo no tiene datos para mostrar');
        else if (excel.sheets.length === 1) await this.addSheet(file.name, excel.read(excel.sheets[0]));
        else this.sheetChoice.set({ fileName: file.name, excel });
      } catch (error) {
        logError('Error al leer el Excel', error);
        this.toast.error('No se pudo leer el archivo. Si tiene contraseña, guárdalo sin ella e inténtalo de nuevo.');
      }
    });
  }

  async chooseSheet(sheet: string): Promise<void> {
    const choice = this.sheetChoice();
    this.sheetChoice.set(null);
    if (!choice) return;
    await this.whileBusy('Cargando la hoja... por favor espera', async () => {
      try {
        await this.addSheet(`${choice.fileName} - ${sheet}`, choice.excel.read(sheet));
      } catch (error) {
        logError('Error al cargar la hoja del Excel', error);
        this.toast.error('No se pudo cargar la hoja');
      }
    });
  }

  private async addSheet(fileName: string, { data, format, isTruncated }: ExcelTable): Promise<void> {
    // Sin "Encabezado": taparía el formato que ya trae la primera fila.
    const csvConfig = { hasHeader: false, delimiter: ',' };
    await this.addTable(fileName, { tabularData: data, tableFormat: format, csvConfig });
    if (isTruncated) this.toast.warning('El Excel es muy grande: se cargaron las primeras 1.000 filas y 60 columnas');
    else this.toast.success('Excel cargado y listo para editar');
  }

  private async addTable(fileName: string, content: Partial<AssetEvidence>): Promise<void> {
    const table: AssetEvidence = {
      id: evidenceId('csv'),
      stepId: this.exec.currentStep()!.stepId,
      fileName,
      type: 'csv',
      timestamp: Date.now(),
      ...content,
    };
    await this.add(table);
    this.tableInEditor.set(table);
  }

  /** Guarda la imagen y la abre en el editor. Quien llama espera hasta que quede guardada. */
  private async addImage(base64: string): Promise<void> {
    const step = this.exec.currentStep();
    if (!step) {
      this.toast.warning('No hay un paso activo para guardar la evidencia');
      return;
    }
    this.busyText.set('Guardando evidencia... por favor espera');
    const size = await imageSize(base64).catch(() => null);
    if (!size) {
      this.toast.error('No se pudo procesar la imagen');
      return;
    }
    try {
      const image: AssetEvidence = {
        id: evidenceId('img'),
        stepId: step.stepId,
        fileName: `evidencia_${Date.now()}.png`,
        type: 'image',
        base64Data: base64,
        originalBase64: base64,
        naturalWidth: size.width,
        naturalHeight: size.height,
        timestamp: Date.now(),
      };
      await this.add(image);
      // Sin aviso aquí: el editor se abre de inmediato y el aviso llega al pulsar Guardar.
      this.imageDescription.set('');
      this.imageInEditor.set(image);
    } catch (error) {
      logError('Error al guardar la evidencia', error);
      this.toast.error('Error al guardar la evidencia');
    }
  }

  private async add(evidence: AssetEvidence): Promise<void> {
    this.exec.patchCurrentStep({ evidences: [...(this.exec.currentStep()?.evidences ?? []), evidence] });
    await this.storage.saveImage(evidence);
    await this.exec.saveProgress();
  }

  private async whileBusy(text: string, task: () => Promise<void>): Promise<void> {
    this.busyText.set(text);
    try {
      await task();
    } finally {
      this.busyText.set(null);
    }
  }

  // ── Ver y editar ──

  async view(evidence: AssetEvidence): Promise<void> {
    if (evidence.type !== 'image') return this.edit(evidence);
    const image = await this.withContent(evidence);
    if (image) this.preview.set(image);
  }

  async edit(evidence: AssetEvidence): Promise<void> {
    const loaded = await this.withContent(evidence);
    if (!loaded) return;
    if (loaded.type === 'csv') {
      this.tableInEditor.set(loaded);
      return;
    }
    this.imageDescription.set(loaded.description || '');
    this.imageInEditor.set(loaded);
  }

  /** La evidencia con su imagen o sus datos: abierta sin ellos, al guardar quedaría vacía. */
  private async withContent(evidence: AssetEvidence): Promise<AssetEvidence | null> {
    if (hasContent(evidence)) return evidence;
    const loaded = await this.reload(evidence);
    if (!loaded) this.toast.error('No se pudo cargar la evidencia. Inténtalo de nuevo.');
    return loaded;
  }

  closeImageEditor(): void {
    this.imageInEditor.set(null);
    this.imageDescription.set('');
  }

  async saveEditedImage({ base64, stateJson }: { base64: string; stateJson: string }): Promise<void> {
    const image = this.imageInEditor();
    if (!image) return;
    await this.whileBusy('Guardando cambios de la imagen... por favor espera', async () => {
      try {
        await this.replace({
          ...image,
          base64Data: base64,
          originalBase64: image.originalBase64 || image.base64Data || base64,
          editorStateJson: stateJson,
          description: this.imageDescription().trim() || image.description,
        });
        this.closeImageEditor();
        this.toast.success('Imagen guardada correctamente');
      } catch (error) {
        logError('Error al guardar la imagen editada', error);
        this.toast.error('Error al guardar los cambios de la imagen');
      }
    });
  }

  async saveEditedTable(result: { data: unknown[][]; hasHeader: boolean; rowColors?: string[] }): Promise<void> {
    const table = this.tableInEditor();
    if (!table) return;
    await this.replace({
      ...table,
      tabularData: result.data,
      csvConfig: { hasHeader: result.hasHeader, delimiter: ',' },
      rowColors: result.rowColors,
    });
    this.tableInEditor.set(null);
    this.toast.success('Datos y anotaciones guardados correctamente');
  }

  async saveDescription(evidence: AssetEvidence, text: string): Promise<void> {
    this.describingId.set(null);
    const description = text.trim();
    if ((evidence.description || '') === description) return;
    try {
      await this.replace({ ...evidence, description: description || undefined });
    } catch (error) {
      logError('Error al guardar la descripción', error);
      this.toast.error('No se pudo guardar la descripción');
    }
  }

  askToRemove(id: string): void {
    this.deletion.ask({
      title: 'Eliminar evidencia',
      message: '¿Eliminar esta evidencia del paso? No se puede deshacer.',
      run: () => this.remove(id),
    });
  }

  async remove(id: string): Promise<void> {
    const evidences = this.exec.currentStep()?.evidences ?? [];
    if (!evidences.some((evidence) => evidence.id === id)) return;
    this.exec.patchCurrentStep({ evidences: evidences.filter((evidence) => evidence.id !== id) });
    await this.storage.deleteImage(id);
    await this.exec.saveProgress();
    this.toast.success('Evidencia eliminada');
  }

  /** Vuelve a pedir una evidencia que no llegó a cargarse. */
  async reload(evidence: AssetEvidence): Promise<AssetEvidence | null> {
    this.exec.isHydrating.set(true);
    try {
      const saved = await this.storage.getImage(evidence.id);
      if (!saved || !hasContent(saved)) return null;
      const loaded = { ...evidence, ...saved, stepId: evidence.stepId, description: evidence.description };
      this.exec.fillEvidences([loaded]);
      return loaded;
    } catch (error) {
      logWarning('No se pudo descargar la evidencia', error);
      return null;
    } finally {
      this.exec.isHydrating.set(false);
    }
  }

  private async replace(evidence: AssetEvidence): Promise<void> {
    const changed = { ...evidence, timestamp: Date.now() };
    this.exec.replaceEvidences([changed]);
    // Sin su contenido en memoria solo cambió la descripción, que va en la ejecución.
    if (hasContent(changed)) await this.storage.saveImage(changed);
    await this.exec.saveProgress();
  }
}

const evidenceId = (prefix: string): string => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;

/** Lugar para un menú: debajo del botón que se pulsó, alineado a su derecha. */
function below(event: MouseEvent): MenuPosition {
  const { bottom, right } = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return { top: bottom + 6, left: right };
}

async function imageInClipboard(): Promise<Blob | null> {
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((name) => name.startsWith('image/'));
    if (type) return item.getType(type);
  }
  return null;
}
