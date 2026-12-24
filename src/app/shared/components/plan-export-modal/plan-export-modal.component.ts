import { BackdropDirective } from '@shared/directives/backdrop.directive';
import {
  Component,
  ElementRef,
  OnInit,
  OnDestroy,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { HUData } from '@domain/models/hu-data.model';
import { ValidatedPlanInfo, PlanValidationError } from '@domain/models/azure-devops-evidence.model';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { ToastService } from '@core/services/toast.service';
import { WordExporterComponent } from '../word-exporter/word-exporter.component';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-plan-export-modal',
  standalone: true,
  imports: [BackdropDirective, FormsModule, WordExporterComponent],
  templateUrl: './plan-export-modal.component.html',
  styleUrls: ['./plan-export-modal.component.scss'],
  host: {
    'document:keydown.escape': 'onEscape()',
  },
})
export class PlanExportModalComponent implements OnInit, OnDestroy {
  private evidenceService = inject(AzureDevOpsEvidenceService);
  private toastService = inject(ToastService);
  private hostRef = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly testPlanTitle = input<string>('');
  readonly previewHtmlContent = input<string>('');
  readonly repositoryLink = input<string>('');
  readonly outOfScopeContent = input<string>('');
  readonly strategyContent = input<string>('');
  readonly limitationsContent = input<string>('');
  readonly assumptionsContent = input<string>('');
  readonly teamContent = input<string>('');
  readonly huList = input<HUData[]>([]);

  readonly closed = output<void>();

  readonly wordExporter = viewChild<WordExporterComponent>('wordExporter');

  /** Sub-modal "Enviar a Azure DevOps" (mismo patrón que Gestionar evidencias). */
  showAzureModal = false;

  // Copiar al portapapeles
  copiedToClipboard: boolean = false;

  // Estado de Azure DevOps
  inputPlanId: string = '';
  isValidating: boolean = false;
  isSending: boolean = false;
  planValidated: boolean = false;
  validatedPlan: ValidatedPlanInfo | null = null;
  validationError: PlanValidationError | null = null;
  sendCompleted: boolean = false;
  sendError: string = '';

  private previousBodyOverflow: string | null = null;
  /** Elemento que tenía el foco antes de abrir el modal, para restaurarlo al cerrar (accesibilidad). */
  private lastFocusedElement: HTMLElement | null = null;

  ngOnInit(): void {
    if (typeof document !== 'undefined') {
      this.lastFocusedElement = (document.activeElement as HTMLElement) || null;
      this.previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
  }

  ngOnDestroy(): void {
    if (typeof document !== 'undefined' && this.previousBodyOverflow !== null) {
      document.body.style.overflow = this.previousBodyOverflow;
      this.previousBodyOverflow = null;
    }
    // Devuelve el foco al elemento que abrió el modal.
    this.lastFocusedElement?.focus?.();
    this.lastFocusedElement = null;
  }

  /** Escape cierra primero el sub-modal de Azure y después el modal (bloqueado si hay un proceso en curso). */
  onEscape(): void {
    if (this.showAzureModal) {
      this.closeAzureModal();
      return;
    }
    this.close();
  }

  /** Nº de historias de usuario incluidas en el plan (solo informativo). */
  get huCount(): number {
    return this.huList()?.length || 0;
  }

  /** Nº total de casos de prueba del plan (solo informativo). */
  get scenarioCount(): number {
    return (this.huList() || []).reduce((sum, hu) => sum + (hu.detailedTestCases?.length || 0), 0);
  }

  /** true si no hay escenarios que exportar: permite avisar antes de intentarlo. */
  get hasNoScenarios(): boolean {
    return this.scenarioCount === 0;
  }

  /** Indica si alguna operación bloquea el cierre del modal. */
  get isBusy(): boolean {
    return this.isValidating || this.isSending;
  }

  close(): void {
    if (!this.isValidating && !this.isSending) {
      // TODO: The 'emit' function requires a mandatory void argument
      this.closed.emit();
    }
  }

  openAzureModal(): void {
    if (this.isBusy) return;
    this.sendCompleted = false;
    this.sendError = '';
    this.showAzureModal = true;
    setTimeout(() => this.hostRef.nativeElement.querySelector<HTMLInputElement>('#plan-export-plan-id')?.focus());
  }

  closeAzureModal(): void {
    if (this.isBusy) return;
    this.showAzureModal = false;
  }

  /** Botón principal del sub-modal: validar, enviar o cerrar según el paso. */
  async azurePrimaryAction(): Promise<void> {
    if (this.sendCompleted) {
      this.closeAzureModal();
      return;
    }
    if (!this.planValidated) {
      await this.validatePlan();
      return;
    }
    await this.sendPlanToAzure();
  }

  get azurePrimaryLabel(): string {
    if (this.sendCompleted) return 'Cerrar';
    if (this.isValidating) return 'Validando...';
    if (this.isSending) return 'Enviando...';
    return this.planValidated ? 'Enviar a Azure' : 'Validar plan';
  }

  get azurePrimaryDisabled(): boolean {
    if (this.isBusy) return true;
    return !this.planValidated && !this.sendCompleted && !this.inputPlanId.trim();
  }

  // --- LÓGICA DE EXPORTACIÓN LOCAL ---

  private buildPlainTextFromPreviewHtml(): string {
    return (
      (this.previewHtmlContent() || '')
        .replace(/<h1[^>]*>(.*?)<\/h1>/gi, (match, title) => `\n\n${title.toUpperCase()}\n\n`)
        .replace(/<h2[^>]*>(.*?)<\/h2>/gi, (match, title) => `\n\n${title.toUpperCase()}\n\n`)
        .replace(/<h3[^>]*>(.*?)<\/h3>/gi, (match, title) => `\n\n${title}\n\n`)
        .replace(/<li[^>]*>(.*?)<\/li>/gi, ' • $1\n')
        // Tabla: cada celda separada por tab, cada fila con salto de línea.
        .replace(/<\/tr>/gi, '\n')
        .replace(/<t[hd][^>]*>(.*?)<\/t[hd]>/gi, '$1\t')
        .replace(/<p[^>]*>(.*?)<\/p>/gi, '$1\n\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/\t\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    );
  }

  private buildApaClipboardHtml(): string {
    const safeContent = this.previewHtmlContent() || '';
    return `<!doctype html>
<html lang="es">
<head>
    <meta charset="utf-8">
    <style>
        body { font-family: "Times New Roman", Times, serif; font-size: 12pt; line-height: 2; margin: 1in; color: #000; }
        h1, h2, h3 { font-weight: bold; margin: 0 0 12pt 0; page-break-after: avoid; }
        h1 { font-size: 16pt; }
        h2 { font-size: 14pt; }
        h3 { font-size: 12pt; }
        p { margin: 0 0 12pt 0; text-align: left; }
        ul, ol { margin: 0 0 12pt 24pt; padding: 0; }
        li { margin: 0 0 6pt 0; }
        table { border-collapse: collapse; width: 100%; margin: 0 0 12pt 0; }
        th, td { border: 1px solid #000; padding: 6pt 10pt; text-align: left; vertical-align: top; }
        th { font-weight: bold; background: #f0f0f0; }
    </style>
</head>
<body>
${safeContent}
</body>
</html>`;
  }

  async copyToClipboard(): Promise<void> {
    if (!this.previewHtmlContent()) return;

    const textContent = this.buildPlainTextFromPreviewHtml();
    const htmlContent = this.buildApaClipboardHtml();

    try {
      const ClipboardItemCtor = (window as Window & { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
      if (navigator.clipboard?.write && ClipboardItemCtor) {
        const item = new ClipboardItemCtor({
          'text/html': new Blob([htmlContent], { type: 'text/html' }),
          'text/plain': new Blob([textContent], { type: 'text/plain' }),
        });
        await navigator.clipboard.write([item]);
        this.triggerCopied();
        return;
      }

      await navigator.clipboard.writeText(textContent);
      this.triggerCopied();
    } catch (err) {
      logError('Error al copiar', err);
      this.toastService.error('Error al copiar al portapapeles.');
    }
  }

  private triggerCopied(): void {
    this.copiedToClipboard = true;
    this.toastService.success('Copiado al portapapeles');
    setTimeout(() => {
      this.copiedToClipboard = false;
    }, 2500);
  }

  downloadPdf(): void {
    const wordExporter = this.wordExporter();
    if (wordExporter) {
      wordExporter.downloadScenariosPdf();
    }
  }

  downloadDocx(): void {
    const wordExporter = this.wordExporter();
    if (wordExporter) {
      wordExporter.exportToWord();
    }
  }

  // --- LÓGICA DE AZURE DEVOPS ---

  async validatePlan(): Promise<void> {
    if (!this.inputPlanId.trim()) return;

    this.isValidating = true;
    this.validationError = null;

    try {
      const result = await this.evidenceService.validateTestPlan(this.inputPlanId.trim());
      this.validatedPlan = result;
      this.planValidated = true;
      this.toastService.success('Plan de Azure DevOps validado correctamente');
    } catch (error) {
      logError('Error al validar plan en Azure', error);
      this.validationError = (error as PlanValidationError | null) || {
        code: 'UNKNOWN',
        message: 'Error desconocido al validar el plan en Azure DevOps',
      };
      this.toastService.error(this.getValidationErrorMessage());
    } finally {
      this.isValidating = false;
    }
  }

  getValidationErrorMessage(): string {
    if (!this.validationError) return '';
    return this.validationError.message || 'Error al validar el plan de Azure DevOps.';
  }

  resetValidation(): void {
    this.planValidated = false;
    this.validatedPlan = null;
    this.validationError = null;
    this.sendCompleted = false;
    this.sendError = '';
  }

  async sendPlanToAzure(): Promise<void> {
    if (!this.validatedPlan) {
      this.toastService.error('Debes validar el plan de Azure DevOps primero.');
      return;
    }

    this.isSending = true;
    this.sendError = '';
    this.sendCompleted = false;

    try {
      const planId = this.validatedPlan.planId;
      const titleToUpdate = this.testPlanTitle() || `Plan de Pruebas ${planId}`;
      // El work item ya tiene el título (System.Title): la descripción empieza
      // directamente en el repositorio, sin repetir "Plan de Pruebas: …".
      const descriptionToUpdate = (this.previewHtmlContent() || '').replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>\s*/i, '');

      await this.evidenceService.updateTestPlanFields(planId, titleToUpdate, descriptionToUpdate);

      this.sendCompleted = true;
      this.toastService.success(`Plan ${planId} actualizado en Azure DevOps exitosamente`);
    } catch (error) {
      logError('Error al enviar plan a Azure DevOps', error);
      this.sendError = describeError(error, 'Error al actualizar el plan en Azure DevOps.');
      this.toastService.error(this.sendError);
    } finally {
      this.isSending = false;
    }
  }
}
