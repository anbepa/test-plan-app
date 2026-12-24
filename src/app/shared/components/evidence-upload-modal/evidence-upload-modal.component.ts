import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, OnInit, OnDestroy, inject, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlanExecution } from '@domain/models/hu-data.model';
import { HUData, TestRun } from '@domain/models/hu-data.model';
import {
  EvidenceUploadProgress,
  ValidatedPlanInfo,
  EvidenceUploadState,
  PlanValidationError,
} from '@domain/models/azure-devops-evidence.model';
import { EvidenceUploadOrchestrator } from '@infrastructure/helpers/export/evidence-upload-orchestrator.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { ToastService } from '@core/services/toast.service';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';

/** Formatos ofimáticos que se generan en el cliente. */
export interface OfficeFormats {
  docx: boolean;
  pdf: boolean;
  excel: boolean;
}

@Component({
  selector: 'app-evidence-upload-modal',
  standalone: true,
  imports: [BackdropDirective, CommonModule, FormsModule],
  templateUrl: './evidence-upload-modal.component.html',
  styleUrls: ['./evidence-upload-modal.component.scss'],
})
export class EvidenceUploadModalComponent implements OnInit, OnDestroy {
  private orchestrator = inject(EvidenceUploadOrchestrator);
  private evidenceService = inject(AzureDevOpsEvidenceService);
  private toastService = inject(ToastService);
  private exportService = inject(ExportService);

  readonly execution = input<PlanExecution | null>(null);
  readonly testRun = input<TestRun | null>(null);
  readonly huData = input<HUData | null>(null);
  /** Cuando es true, el componente renderiza solo el contenido (sin overlay ni header propios), para ser embebido en un modal contenedor. */
  readonly embedded = input(false);
  /** ID de plan ya validado previamente (misma sesión), para no volver a pedirlo. */
  readonly prefillPlanId = input('');

  readonly closed = output<void>();
  readonly processing = output<{
    isProcessing: boolean;
    message: string;
  }>();
  /** Emitido cuando un plan es validado exitosamente, para que el padre lo recuerde. */
  readonly planValidatedEvent = output<{
    planId: string;
    planTitle: string;
  }>();

  // Estado del modal
  inputPlanId = '';
  inputFileName = '';
  // Por defecto se marcan los tres formatos ofimáticos para agilizar la carga.
  selectedFormats: OfficeFormats = { docx: true, pdf: true, excel: true };
  isValidating = false;
  isUploading = false;
  planValidated = false;
  validatedPlan: ValidatedPlanInfo | null = null;
  validationError: PlanValidationError | null = null;
  uploadCompleted = false;
  uploadError = '';
  currentPhaseMessage = '';
  canRetryStep = false;
  serenityDispatched = false;

  private progress$ = new Subject<EvidenceUploadProgress>();
  private destroy$ = new Subject<void>();

  ngOnInit(): void {
    this.serenityDispatched = false;
    const prefillPlanId = this.prefillPlanId();
    if (prefillPlanId) {
      this.inputPlanId = prefillPlanId;
    }
    this.progress$.pipe(takeUntil(this.destroy$)).subscribe((progress) => {
      this.updateProgress(progress);
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  close(): void {
    if (!this.isValidating && !this.isUploading) {
      // TODO: The 'emit' function requires a mandatory void argument
      this.closed.emit();
    }
  }

  /** Abre el plan recién vinculado en Azure DevOps (nueva pestaña). */
  openPlanInDevOps(): void {
    const url = this.validatedPlan?.sourceUrl;
    if (url) {
      window.open(url, '_blank', 'noopener');
    }
  }

  async validatePlan(): Promise<void> {
    if (!this.inputPlanId.trim()) return;

    this.isValidating = true;
    this.validationError = null;
    this.processing.emit({ isProcessing: true, message: 'Validando plan...' });

    try {
      const result = await this.evidenceService.validateTestPlan(this.inputPlanId);

      this.validatedPlan = result;
      this.planValidated = true;
      this.planValidatedEvent.emit({ planId: result.planId, planTitle: result.planTitle });
      this.toastService.success('Plan validado correctamente');
    } catch (error: unknown) {
      logError('[validatePlan] Error', error);

      this.validationError = (error as PlanValidationError | null) || {
        code: 'UNKNOWN',
        message: 'Error desconocido al validar el plan',
      };
      this.toastService.error(this.getValidationErrorMessage());
    } finally {
      this.isValidating = false;
      this.processing.emit({ isProcessing: false, message: '' });
    }
  }

  /**
   * Empaqueta y carga los formatos ofimáticos. Por defecto usa los formatos marcados y el
   * nombre del formulario; `override` permite cargar un formato suelto con su propio nombre.
   */
  async startUpload(override?: { formats: OfficeFormats; fileName: string }): Promise<void> {
    if (!this.validatedPlan || !this.execution()) {
      this.toastService.error('Falta información necesaria para la carga');
      return;
    }

    this.isUploading = true;
    this.uploadError = '';
    this.uploadCompleted = false;
    this.processing.emit({ isProcessing: true, message: 'Generando evidencias...' });

    try {
      const formats = override?.formats || this.selectedFormats;
      // Word, PDF y Excel se adjuntan en su formato (sin .zip): el nombre es la base y
      // cada archivo lleva su extensión (.docx, .pdf, .xlsx).
      const baseName = this.officeBaseName(override?.fileName ?? this.inputFileName, 'Evidencia');
      const zipNameTemplate = `${baseName}.zip`;

      const extraFiles = await this.buildExtraFiles(formats, baseName);

      this.orchestrator
        .watchProgress()
        .pipe(takeUntil(this.destroy$))
        .subscribe((progress) => {
          this.progress$.next(progress);
        });

      const effectiveTestRun = this.buildEffectiveTestRun();

      await this.orchestrator.executeFlow(this.validatedPlan!.planId, effectiveTestRun, zipNameTemplate, {
        formats: { serenity: false, ...formats },
        extraFiles,
      });

      this.uploadCompleted = true;
      this.toastService.success('Evidencias subidas y vinculadas correctamente');
    } catch (error) {
      logError('[startUpload] Error', error);

      this.uploadError = describeError(error, 'Error desconocido al cargar las evidencias');
      this.toastService.error(this.uploadError);
      this.canRetryStep = true;
    } finally {
      this.isUploading = false;
      this.processing.emit({ isProcessing: false, message: '' });
    }
  }

  private buildEffectiveTestRun(): TestRun {
    const testRun = this.testRun();
    if (testRun?.executionId) {
      return testRun;
    }

    const execution = this.execution();
    const executionId = execution?.id;
    if (!executionId) {
      throw new Error('No se encontró executionId para generar el reporte Serenity.');
    }

    const now = Date.now();
    return {
      id: testRun?.id || `adhoc-${executionId}`,
      name: testRun?.name || `Ejecución ${execution?.huTitle || 'manual'}`,
      huId: testRun?.huId || execution?.huId || '',
      huTitle: testRun?.huTitle || execution?.huTitle || 'HU',
      testPlanId: testRun?.testPlanId || this.validatedPlan?.planId || '',
      testPlanTitle: testRun?.testPlanTitle || this.validatedPlan?.planTitle || 'Plan',
      status: testRun?.status || 'In Progress',
      notes: testRun?.notes || '',
      tags: testRun?.tags || [],
      milestone: testRun?.milestone || '',
      selectedTestCaseIds: testRun?.selectedTestCaseIds || [],
      includeAllTestCases: testRun?.includeAllTestCases ?? true,
      totalTestCases: testRun?.totalTestCases || execution?.testCases?.length || 0,
      completedTestCases: testRun?.completedTestCases || 0,
      executionId,
      createdAt: testRun?.createdAt || now,
      updatedAt: testRun?.updatedAt || now,
    };
  }

  resetToPlantId(): void {
    this.planValidated = false;
    this.validatedPlan = null;
    this.uploadError = '';
    this.uploadCompleted = false;
    this.inputPlanId = '';
    this.serenityDispatched = false;
  }

  /**
   * Sanea un nombre de archivo .zip: elimina caracteres inválidos y garantiza la extensión.
   */
  sanitizeZipName(name: string, fallback: string): string {
    let n = (name || '').trim() || fallback;
    n = n.replace(/[\\/:*?"<>|]+/g, '_');
    if (!/\.zip$/i.test(n)) n += '.zip';
    return n;
  }

  /**
   * Nombre base (sin extensión) de un archivo de evidencia ofimática: elimina
   * caracteres inválidos y una extensión que el usuario haya escrito (.zip, .docx, .pdf, .xlsx).
   */
  officeBaseName(name: string, fallback: string): string {
    const n =
      (name || '')
        .trim()
        .replace(/\.(zip|docx|pdf|xlsx)$/i, '')
        .trim() || fallback;
    return n.replace(/[\\/:*?"<>|]+/g, '_');
  }

  hasSelectedFormat(): boolean {
    return this.selectedFormats.docx || this.selectedFormats.pdf || this.selectedFormats.excel;
  }

  private async buildExtraFiles(formats: OfficeFormats, baseName: string): Promise<{ name: string; base64: string }[]> {
    const files: { name: string; base64: string }[] = [];
    const execution = this.execution();
    if (!execution) return files;

    if (formats.docx) {
      this.processing.emit({ isProcessing: true, message: 'Generando documento Word...' });
      const blob = (await this.exportService.exportExecutionToDOCX(execution, this.huData(), undefined, true)) as Blob;
      files.push({ name: `${baseName}.docx`, base64: await this.blobToBase64(blob) });
    }

    if (formats.pdf) {
      this.processing.emit({ isProcessing: true, message: 'Generando documento PDF...' });
      const blob = (await this.exportService.exportExecutionToPDF(execution, this.huData(), undefined, true)) as Blob;
      files.push({ name: `${baseName}.pdf`, base64: await this.blobToBase64(blob) });
    }

    if (formats.excel) {
      this.processing.emit({ isProcessing: true, message: 'Generando documento Excel...' });
      const blob = (await this.exportService.exportExecutionToXLSX(execution, this.huData(), undefined, true)) as Blob;
      files.push({ name: `${baseName}.xlsx`, base64: await this.blobToBase64(blob) });
    }

    return files;
  }

  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  getValidationErrorMessage(): string {
    if (!this.validationError) return '';

    const messages: { [key: string]: string } = {
      EMPTY_ID: 'El ID del plan no puede estar vacío',
      INVALID_FORMAT: 'El formato del ID no es válido. Debe ser numérico',
      NOT_FOUND: 'El plan no existe en Azure DevOps',
      UNAUTHORIZED: 'No tiene permisos para acceder a este plan',
      INVALID_RESPONSE: 'La respuesta de Azure DevOps no es válida',
      NO_AREA_PATH: 'El plan no tiene un área asignada',
      CANNOT_EXTRACT_PROJECT_ID: 'No se puede extraer el ID del proyecto',
      INVALID_WORK_ITEM_TYPE: 'El Work Item no es un plan de pruebas válido',
      NETWORK_ERROR: 'Error de conexión con Azure DevOps',
    };

    return messages[this.validationError.code] || this.validationError.message;
  }

  private updateProgress(progress: EvidenceUploadProgress): void {
    if (progress.serenityProgress?.phase) {
      this.currentPhaseMessage = `${progress.serenityProgress.phase}... ${progress.serenityProgress.percentage || 0}%`;
    } else if (progress.compressionProgress) {
      this.currentPhaseMessage = `Comprimiendo... ${progress.compressionProgress.filesProcessed || 0}/${progress.compressionProgress.totalFiles || 0}`;
    } else if (progress.uploadProgress) {
      this.currentPhaseMessage = `Cargando... ${progress.uploadProgress.percentage || 0}%`;
    } else {
      this.currentPhaseMessage = progress.state;
    }

    if (progress.state === EvidenceUploadState.FAILED) {
      this.uploadError = 'Error en la carga de evidencias';
      this.canRetryStep = true;
    } else if (progress.state === EvidenceUploadState.COMPLETED) {
      this.uploadCompleted = true;
    }
  }
}
