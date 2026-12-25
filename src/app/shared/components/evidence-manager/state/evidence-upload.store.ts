import { Injectable, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { PlanValidationError, ValidatedPlanInfo } from '@domain/models/azure-devops-evidence.model';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { SerenityReportRecord, SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { describeError } from '@shared/utils/error-message';
import { readBase64 } from '@shared/utils/files';
import { logError } from '@shared/utils/log-error';
import { EvidenceDownloadStore } from './evidence-download.store';
import { EvidenceSource, OFFICE_FORMATS, OfficeFormat, baseFileName } from './evidence-formats';

const MB = 1024 * 1024;
/** Límite por adjunto de Azure DevOps Services. */
const MAX_ATTACHMENT_MB = 60;

const VALIDATION_ERROR: Partial<Record<PlanValidationError['code'], string>> = {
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

/** Carga las evidencias a un plan de pruebas de Azure DevOps. */
@Injectable()
export class EvidenceUploadStore {
  private readonly documents = inject(EvidenceDownloadStore);
  private readonly azure = inject(AzureDevOpsEvidenceService);
  private readonly serenity = inject(SerenityReportService);
  private readonly toast = inject(ToastService);

  /** ID del plan que escribe el usuario. */
  readonly planId = signal('');
  /** Plan ya validado: se usa en las siguientes cargas sin volver a pedirlo. */
  readonly plan = signal<ValidatedPlanInfo | null>(null);
  /** Paso de la carga en curso; `null` si no hay ninguna. */
  readonly busyText = signal<string | null>(null);

  forgetPlan(): void {
    this.plan.set(null);
    this.planId.set('');
  }

  /** El plan escrito, validado en Azure DevOps; `null` si no existe o no se pudo consultar. */
  async validatePlan(): Promise<ValidatedPlanInfo | null> {
    const planId = this.planId().trim();
    if (!planId) return null;
    if (this.plan()?.planId === planId) return this.plan();
    this.busyText.set('Validando plan...');
    try {
      this.plan.set(await this.azure.validateTestPlan(planId));
      this.toast.success('Plan validado correctamente');
      return this.plan();
    } catch (error) {
      logError('Error al validar el plan de Azure', error);
      const { code, message } = (error ?? {}) as Partial<PlanValidationError>;
      this.toast.error((code && VALIDATION_ERROR[code]) || message || 'Error desconocido al validar el plan');
      return null;
    } finally {
      this.busyText.set(null);
    }
  }

  /** Genera los formatos y los adjunta al plan, cada uno con su extensión. */
  async uploadDocuments(
    plan: ValidatedPlanInfo,
    formats: OfficeFormat[],
    fileName: string,
    source: EvidenceSource,
  ): Promise<void> {
    this.busyText.set('Generando evidencias...');
    try {
      const files: { name: string; blob: Blob }[] = [];
      for (const { id, name, ext } of OFFICE_FORMATS.filter((format) => formats.includes(format.id))) {
        this.busyText.set(`Generando documento ${name}...`);
        files.push({ name: `${baseFileName(fileName)}${ext}`, blob: await this.documents.createFile(id, source) });
      }
      this.checkSizes(files);
      for (const { name, blob } of files) await this.attach(plan, name, blob);
      this.toast.success('Evidencias subidas y vinculadas correctamente');
    } catch (error) {
      logError('Error al cargar las evidencias', error);
      this.toast.error(describeError(error, 'Error desconocido al cargar las evidencias'));
    } finally {
      this.busyText.set(null);
    }
  }

  /** Adjunta al plan un reporte Serenity ya generado. */
  async uploadSerenity(plan: ValidatedPlanInfo, report: SerenityReportRecord, fileName: string): Promise<void> {
    this.busyText.set('Cargando reporte Serenity...');
    try {
      await this.attach(plan, fileName, await this.serenity.downloadReport(report));
      this.toast.success(`Reporte Serenity cargado al plan ${plan.planId}`);
    } catch (error) {
      this.toast.error('Error al cargar el reporte: ' + describeError(error, 'Error desconocido'));
    } finally {
      this.busyText.set(null);
    }
  }

  private async attach(plan: ValidatedPlanInfo, name: string, blob: Blob): Promise<void> {
    const content = await readBase64(blob);
    await this.azure.uploadAttachment(plan.planId, plan.areaPath, name, content, plan.planTitle, plan.projectId);
  }

  /** Se avisa antes de subir nada: así no queda una carga a medias. */
  private checkSizes(files: { name: string; blob: Blob }[]): void {
    const tooBig = files.filter(({ blob }) => blob.size > MAX_ATTACHMENT_MB * MB);
    if (!tooBig.length) return;
    const list = tooBig.map(({ name, blob }) => `${name} (${(blob.size / MB).toFixed(1)} MB)`).join(', ');
    throw new Error(
      `Azure DevOps admite adjuntos de hasta ${MAX_ATTACHMENT_MB} MB y estos archivos lo superan: ${list}. Reduce las evidencias o descárgalo y compártelo por otro medio.`,
    );
  }
}
