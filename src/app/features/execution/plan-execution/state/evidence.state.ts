import { ElementRef } from '@angular/core';
import { AssetEvidence, ExecutionStep } from '@shared/models/hu-data.model';

import { CaseEditingState } from './case-editing.state';

/** Evidencias del paso activo: imágenes, CSV, editores y descripción. */
export abstract class EvidenceState extends CaseEditingState {
  /** Selectores de archivo del panel de evidencias visible (los registra el panel). */
  fileInput?: ElementRef<HTMLInputElement>;
  csvInput?: ElementRef<HTMLInputElement>;
  selectedImage: AssetEvidence | null = null;
  showImageViewer = false;
  showDataEditor = false;
  showUploadMenu = false;
  showReportSettings = false;
  uploadMenuPos: { top: number; left: number } = { top: 0, left: 0 };
  reportSettingsPos: { top: number; left: number } = { top: 0, left: 0 };

  openUploadMenu(event: MouseEvent): void {
    const btn = event.currentTarget as HTMLElement;
    const rect = btn.getBoundingClientRect();
    this.uploadMenuPos = { top: rect.bottom + 6, left: rect.right };
    this.showUploadMenu = !this.showUploadMenu;
    this.showReportSettings = false;
  }

  openReportSettings(event: MouseEvent): void {
    const btn = event.currentTarget as HTMLElement;
    const rect = btn.getBoundingClientRect();
    this.reportSettingsPos = { top: rect.bottom + 6, left: rect.right };
    this.showReportSettings = !this.showReportSettings;
    this.showUploadMenu = false;
  }
  /** ID de la evidencia cuya descripción inline se está editando en la galería */
  editingDescriptionId: string | null = null;
  previewImage: AssetEvidence | null = null;
  pendingImageBase64: string = '';
  pendingOriginalBase64: string = '';
  /** Descripción temporal mientras el modal de edición de imagen está abierto */
  pendingImageDescription: string = '';
  pendingTabularData: any[][] = [];
  pendingHasHeader: boolean = true;
  pendingAssetType: 'image' | 'csv' = 'image';
  pendingImageNaturalWidth: number = 1280;
  pendingImageNaturalHeight: number = 720;
  isParsingFile = false;
  loadingText = 'Procesando archivo... por favor espera';

  async updateGridConfig(cols: unknown, rows: unknown): Promise<void> {
    if (!this.currentStep) return;
    this.currentStep.evidenceColumns = Math.min(10, Math.max(1, Number(cols) || 1));
    this.currentStep.evidenceRows = Math.min(10, Math.max(1, Number(rows) || 1));
    await this.autoSaveExecutionState();
  }

  getGridCells(step: ExecutionStep): number[] {
    const cols = Math.max(1, step.evidenceColumns ?? 1);
    const rows = Math.max(1, step.evidenceRows ?? 1);
    const total = cols * rows;
    return Array.from({ length: total }, (_, i) => i);
  }

  triggerFileInput(): void {
    this.fileInput?.nativeElement.click();
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = input.files;

    if (files && files.length > 0) {
      const file = files[0];
      this.loadingText = 'Leyendo archivo... por favor espera';
      this.isParsingFile = true;
      this.cdr.detectChanges();

      const reader = new FileReader();
      reader.onload = (e) => {
        const base64 = e.target?.result as string;
        this.addEvidenceAndOpenEditor(base64, 'archivo').catch(() => {
          this.isParsingFile = false;
          this.cdr.detectChanges();
        });
      };
      reader.onerror = () => {
        this.isParsingFile = false;
        this.toastService.error('Error al leer el archivo');
        this.cdr.detectChanges();
      };

      reader.readAsDataURL(file);
    }

    // Limpiar input
    input.value = '';
  }

  async pasteImageFromClipboard(): Promise<void> {
    try {
      if (!navigator?.clipboard?.read) {
        this.toastService.warning('Tu navegador no soporta pegar imágenes desde portapapeles');
        return;
      }

      this.loadingText = 'Obteniendo imagen del portapapeles... por favor espera';
      this.isParsingFile = true;
      this.cdr.detectChanges();

      const clipboardItems = await navigator.clipboard.read();

      for (const item of clipboardItems) {
        const imageType = item.types.find((type: string) => type.startsWith('image/'));
        if (!imageType) continue;

        const blob = await item.getType(imageType);
        const base64 = await this.blobToDataURL(blob);
        await this.addEvidenceAndOpenEditor(base64, 'portapapeles');
        return;
      }

      this.isParsingFile = false;
      this.toastService.warning('No se encontró ninguna imagen en el portapapeles');
    } catch {
      this.isParsingFile = false;
      this.toastService.error('No se pudo leer el portapapeles. Verifica permisos del navegador');
    }
  }

  private blobToDataURL(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('No se pudo convertir la imagen'));
      reader.readAsDataURL(blob);
    });
  }

  private addEvidenceAndOpenEditor(base64: string, _source: 'archivo' | 'portapapeles'): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!this.currentStep || !this.execution) {
        this.toastService.warning('No hay un paso activo para guardar la evidencia');
        resolve();
        return;
      }

      this.loadingText = 'Guardando evidencia... por favor espera';
      this.isParsingFile = true;
      this.cdr.detectChanges();

      const img = new Image();
      img.onload = async () => {
        try {
          const evidenceId = `img_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
          const newImage: AssetEvidence = {
            id: evidenceId,
            stepId: this.currentStep!.stepId,
            fileName: `evidencia_${Date.now()}.png`,
            type: 'image',
            base64Data: base64,
            originalBase64: base64,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
            timestamp: Date.now(),
          };

          this.currentStep!.evidences.push(newImage);
          await this.storageService.saveImage(newImage);
          await this.autoSaveExecutionState();

          this.pendingImageBase64 = base64;
          this.pendingOriginalBase64 = base64;
          this.pendingImageNaturalWidth = img.naturalWidth;
          this.pendingImageNaturalHeight = img.naturalHeight;
          this.selectedImage = newImage;
          this.editingImageId = evidenceId;
          this.showImageEditor = true;

          await this.updateStats();
          // Sin aviso aquí: la imagen ya quedó guardada y el editor se abre de
          // inmediato; el aviso llega al pulsar Guardar (antes salían dos seguidos).
          resolve();
        } catch (err) {
          console.error('Error saving image:', err);
          this.toastService.error('Error al guardar la evidencia');
          reject(err);
        } finally {
          this.isParsingFile = false;
          this.cdr.detectChanges();
        }
      };

      img.onerror = () => {
        this.isParsingFile = false;
        this.toastService.error('No se pudo procesar la imagen');
        this.cdr.detectChanges();
        reject(new Error('Image processing failed'));
      };

      img.src = base64;
    });
  }

  openAssetEditor(asset: AssetEvidence): void {
    this.selectedImage = asset;
    this.editingImageId = asset.id;

    if (asset.type === 'image') {
      this.pendingImageBase64 = asset.base64Data || '';
      this.pendingOriginalBase64 = asset.originalBase64 || asset.base64Data || '';
      this.pendingImageDescription = asset.description || '';
      this.showImageEditor = true;
    } else if (asset.type === 'csv') {
      this.pendingTabularData = asset.tabularData || [];
      this.pendingHasHeader = asset.csvConfig?.hasHeader ?? true;
      this.showDataEditor = true;
    }
  }

  openImageViewer(asset: AssetEvidence): void {
    if (asset.type === 'image') {
      this.previewImage = asset;
      this.showImageViewer = true;
    } else {
      // Para CSV, el visualizador es el mismo editor en modo lectura o simplemente el editor
      this.openAssetEditor(asset);
    }
  }

  triggerCsvInput(): void {
    this.csvInput?.nativeElement.click();
  }

  async onCsvSelected(event: any): Promise<void> {
    const file = event.target.files[0];
    if (!file || !this.currentStep) return;

    if (!file.name.toLowerCase().endsWith('.csv')) {
      this.toastService.warning('Por favor selecciona un archivo .csv');
      return;
    }

    this.loadingText = 'Procesando archivo CSV... por favor espera';
    this.isParsingFile = true;
    const reader = new FileReader();
    reader.onload = async (e: any) => {
      try {
        const arrayBuffer = e.target.result as ArrayBuffer;

        // Try decoding as UTF-8 first, with fatal: true to catch errors
        let text: string;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(arrayBuffer);
        } catch {
          // If UTF-8 fails, use Windows-1252 (common in Excel/CSV Latin America)
          text = new TextDecoder('windows-1252').decode(arrayBuffer);
        }

        const XLSX = await import('xlsx');
        const workbook = XLSX.read(text, { type: 'string', cellDates: true });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];

        // Use raw: true to get the numbers, then format them ourselves for consistency
        const json = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as unknown[][];

        // Format numbers and handle dates
        // Get headers first
        const headers = json[0] || [];

        // Format numbers and handle dates
        const formattedData = json.map((row, rIndex) => {
          if (rIndex === 0) return row; // Header row

          return (row || []).map((cell, cIndex) => {
            const header = String(headers[cIndex] || '').toLowerCase();

            if (typeof cell === 'number') {
              // Check if it's a date column but came as a number (Excel serial date)
              const isDateCol = header.includes('date') || header.includes('_at');

              if (isDateCol && cell > 30000) {
                // Likely an Excel serial date
                cell = new Date(Math.round((cell - 25569) * 86400 * 1000));
              } else {
                // NO format for account_number, nit, product_id, transactional_id, id_reference
                const isIdOrCode =
                  header.includes('account') ||
                  header === 'nit' ||
                  header.includes('product_id') ||
                  header.includes('id_reference') ||
                  header.includes('transactional_id');

                if (isIdOrCode) return String(cell);

                // Format values and generic IDs with commas
                return cell.toLocaleString('en-US', { maximumFractionDigits: 3 });
              }
            }

            if (cell instanceof Date) {
              // Manually format to avoid UTC shifts
              const d = cell;
              const pad = (n: number) => n.toString().padStart(2, '0');
              const ms = d.getMilliseconds().toString().padStart(3, '0');
              const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
              const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
              return `${dateStr} ${timeStr}.${ms}`;
            }

            return cell !== undefined && cell !== null ? String(cell) : '';
          });
        });

        const evidenceId = `csv_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const newAsset: AssetEvidence = {
          id: evidenceId,
          stepId: this.currentStep!.stepId,
          fileName: file.name,
          type: 'csv',
          tabularData: formattedData,
          csvConfig: { hasHeader: true, delimiter: ',' },
          timestamp: Date.now(),
        };

        this.currentStep!.evidences.push(newAsset);
        await this.storageService.saveImage(newAsset);
        await this.autoSaveExecutionState();

        this.pendingTabularData = formattedData;
        this.pendingHasHeader = true;
        this.selectedImage = newAsset;
        this.editingImageId = evidenceId;
        this.showDataEditor = true;

        await this.updateStats();
        this.toastService.success('CSV cargado y listo para editar');
      } catch (err) {
        console.error('Error parsing CSV', err);
        this.toastService.error('Error al procesar el archivo CSV');
      } finally {
        this.isParsingFile = false;
        this.cdr.detectChanges();
      }
    };
    reader.readAsArrayBuffer(file);
    event.target.value = '';
  }

  async onDataSaved(result: { data: unknown[][]; hasHeader: boolean; rowColors?: string[] }): Promise<void> {
    if (!this.currentStep || !this.selectedImage) return;

    const assetIndex = this.currentStep.evidences.findIndex((a) => a.id === this.selectedImage!.id);
    if (assetIndex >= 0) {
      const asset = this.currentStep.evidences[assetIndex];
      asset.tabularData = result.data;
      asset.csvConfig = { ...asset.csvConfig, hasHeader: result.hasHeader, delimiter: ',' };
      asset.rowColors = result.rowColors;
      asset.timestamp = Date.now();
      await this.storageService.saveImage(asset);

      this.execution!.updatedAt = Date.now();
      await this.autoSaveExecutionState();

      this.showDataEditor = false;
      this.selectedImage = null;
      this.editingImageId = null;
      this.toastService.success('Datos y anotaciones guardados correctamente');
    }
  }

  async onImageSaved(data: { base64: string; stateJson: string }): Promise<void> {
    if (!this.currentStep || !this.execution) return;

    this.loadingText = 'Guardando cambios de la imagen... por favor espera';
    this.isParsingFile = true;
    this.cdr.detectChanges();

    try {
      if (this.editingImageId) {
        // Actualizar imagen existente
        const imageIndex = this.currentStep.evidences.findIndex((img: AssetEvidence) => img.id === this.editingImageId);
        if (imageIndex >= 0) {
          const updatedImage = this.currentStep.evidences[imageIndex];
          updatedImage.base64Data = data.base64;
          updatedImage.originalBase64 =
            updatedImage.originalBase64 || this.pendingOriginalBase64 || updatedImage.base64Data;
          updatedImage.editorStateJson = data.stateJson;
          updatedImage.description = this.pendingImageDescription.trim() || updatedImage.description;
          updatedImage.timestamp = Date.now();
          await this.storageService.saveImage(updatedImage);
        }
      } else {
        // Crear nueva imagen
        const newImage: AssetEvidence = {
          id: `img_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
          stepId: this.currentStep.stepId,
          fileName: `evidencia_${Date.now()}.png`,
          type: 'image',
          base64Data: data.base64,
          originalBase64: this.pendingImageBase64,
          editorStateJson: data.stateJson,
          description: this.pendingImageDescription.trim() || undefined,
          naturalWidth: this.pendingImageNaturalWidth,
          naturalHeight: this.pendingImageNaturalHeight,
          timestamp: Date.now(),
        };
        this.currentStep.evidences.push(newImage);
        await this.storageService.saveImage(newImage);
      }

      this.execution.updatedAt = Date.now();
      await this.autoSaveExecutionState();

      this.showImageEditor = false;
      this.editingImageId = null;
      this.selectedImage = null;
      this.pendingImageDescription = '';
      await this.updateStats();
      this.toastService.success('Imagen guardada correctamente');
    } catch (error) {
      console.error('Error onImageSaved:', error);
      this.toastService.error('Error al guardar los cambios de la imagen');
    } finally {
      this.isParsingFile = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Guarda la descripción de una evidencia desde la edición inline de la galería.
   */
  async saveImageDescription(ev: AssetEvidence, newDesc: string): Promise<void> {
    const trimmed = newDesc.trim();
    if (ev.description === trimmed) {
      this.editingDescriptionId = null;
      return;
    }
    ev.description = trimmed || undefined;
    ev.timestamp = Date.now();
    this.editingDescriptionId = null;
    try {
      await this.storageService.saveImage(ev);
      if (this.execution) {
        this.execution.updatedAt = Date.now();
        await this.autoSaveExecutionState();
      }
    } catch (err) {
      console.error('Error guardando descripción:', err);
      this.toastService.error('No se pudo guardar la descripción');
    }
  }

  async deleteImage(imageId: string): Promise<void> {
    if (!this.currentStep) return;

    const index = this.currentStep.evidences.findIndex((img: AssetEvidence) => img.id === imageId);
    if (index >= 0) {
      this.currentStep.evidences.splice(index, 1);
      await this.storageService.deleteImage(imageId);

      if (this.execution) {
        await this.autoSaveExecutionState();
      }

      this.toastService.success('Imagen eliminada');
      await this.updateStats();
    }
  }

  /** Allows the user to click on a skeleton placeholder to force-hydrate and then open the image */
  async hydrateAndOpen(ev: AssetEvidence): Promise<void> {
    if (!ev.id) return;
    this.isHydratingEvidence = true;
    this.cdr.markForCheck();
    try {
      const loaded = await this.storageService.getImage(ev.id);
      if (loaded?.base64Data) {
        ev.base64Data = loaded.base64Data;
        ev.originalBase64 = loaded.originalBase64 || loaded.base64Data;
      }
    } catch {
      /* ignore */
    }
    this.isHydratingEvidence = false;
    this.cdr.markForCheck();
  }
}
