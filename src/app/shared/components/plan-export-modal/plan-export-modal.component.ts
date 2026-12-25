import { BackdropDirective } from '@shared/directives/backdrop.directive';
import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  OnDestroy,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { HUData } from '@domain/models/hu-data.model';
import { ValidatedPlanInfo, PlanValidationError } from '@domain/models/azure-devops-evidence.model';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { ToastService } from '@core/services/toast.service';
import { WordExporterComponent } from '../word-exporter/word-exporter.component';
import { describeError } from '@shared/utils/error-message';
import { focusAfterRender } from '@shared/utils/focus-after-render';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-plan-export-modal',
  imports: [BackdropDirective, FormsModule, WordExporterComponent],
  templateUrl: './plan-export-modal.component.html',
  styleUrls: ['./plan-export-modal.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'onEscape()' },
})
export class PlanExportModalComponent implements OnDestroy {
  private readonly evidenceService = inject(AzureDevOpsEvidenceService);
  private readonly toastService = inject(ToastService);
  private readonly injector = inject(Injector);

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

  private readonly wordExporter = viewChild.required(WordExporterComponent);
  protected readonly isExportingWord = computed(() => this.wordExporter().isExporting());
  protected readonly copiedToClipboard = signal(false);

  protected readonly huCount = computed(() => this.huList().length);
  protected readonly scenarioCount = computed(() =>
    this.huList().reduce((sum, hu) => sum + (hu.detailedTestCases?.length || 0), 0),
  );
  /** true si no hay escenarios que exportar: permite avisar antes de intentarlo. */
  protected readonly hasNoScenarios = computed(() => this.scenarioCount() === 0);

  // ── Envío a Azure DevOps (sub-modal) ──

  protected readonly showAzureModal = signal(false);
  protected readonly inputPlanId = signal('');
  /** Plan de Azure ya validado; se recuerda entre envíos. */
  protected readonly validatedPlan = signal<ValidatedPlanInfo | null>(null);
  protected readonly validationError = signal<string | null>(null);
  protected readonly sendError = signal<string | null>(null);
  protected readonly sendCompleted = signal(false);
  protected readonly isValidating = signal(false);
  protected readonly isSending = signal(false);
  /** Hay una operación en curso: bloquea el cierre del modal. */
  protected readonly isBusy = computed(() => this.isValidating() || this.isSending());
  protected readonly azurePrimaryLabel = computed(() => {
    if (this.sendCompleted()) return 'Cerrar';
    if (this.isValidating()) return 'Validando...';
    if (this.isSending()) return 'Enviando...';
    return this.validatedPlan() ? 'Enviar a Azure' : 'Validar plan';
  });
  protected readonly azurePrimaryDisabled = computed(
    () => this.isBusy() || (!this.validatedPlan() && !this.sendCompleted() && !this.inputPlanId().trim()),
  );

  private readonly previousBodyOverflow = document.body.style.overflow;
  /** Elemento que tenía el foco antes de abrir el modal, para restaurarlo al cerrar (accesibilidad). */
  private readonly lastFocusedElement = document.activeElement as HTMLElement | null;

  constructor() {
    document.body.style.overflow = 'hidden';
  }

  ngOnDestroy(): void {
    document.body.style.overflow = this.previousBodyOverflow;
    this.lastFocusedElement?.focus?.();
  }

  /** Escape cierra primero el sub-modal de Azure y después el modal (bloqueado si hay un proceso en curso). */
  protected onEscape(): void {
    if (this.showAzureModal()) this.closeAzureModal();
    else this.close();
  }

  protected close(): void {
    if (!this.isBusy()) this.closed.emit();
  }

  protected openAzureModal(): void {
    if (this.isBusy()) return;
    this.sendCompleted.set(false);
    this.sendError.set(null);
    this.showAzureModal.set(true);
    focusAfterRender(this.injector, () => document.querySelector<HTMLInputElement>('#plan-export-plan-id'));
  }

  protected closeAzureModal(): void {
    if (!this.isBusy()) this.showAzureModal.set(false);
  }

  /** Botón principal del sub-modal: validar, enviar o cerrar según el paso. */
  protected async azurePrimaryAction(): Promise<void> {
    if (this.sendCompleted()) this.closeAzureModal();
    else if (this.validatedPlan()) await this.sendPlanToAzure();
    else await this.validatePlan();
  }

  // --- LÓGICA DE EXPORTACIÓN LOCAL ---

  private buildPlainTextFromPreviewHtml(): string {
    return (
      this.previewHtmlContent()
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
    const safeContent = this.previewHtmlContent();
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

  protected async copyToClipboard(): Promise<void> {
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
    this.copiedToClipboard.set(true);
    this.toastService.success('Copiado al portapapeles');
    setTimeout(() => this.copiedToClipboard.set(false), 2500);
  }

  protected downloadPdf(): void {
    void this.wordExporter().downloadScenariosPdf();
  }

  protected downloadDocx(): void {
    void this.wordExporter().exportToWord();
  }

  // --- LÓGICA DE AZURE DEVOPS ---

  protected resetValidation(): void {
    this.validatedPlan.set(null);
    this.validationError.set(null);
    this.sendError.set(null);
    this.sendCompleted.set(false);
  }

  private async validatePlan(): Promise<void> {
    const planId = this.inputPlanId().trim();
    if (!planId) return;
    this.isValidating.set(true);
    this.validationError.set(null);
    try {
      this.validatedPlan.set(await this.evidenceService.validateTestPlan(planId));
      this.toastService.success('Plan de Azure DevOps validado correctamente');
    } catch (error) {
      logError('Error al validar plan en Azure', error);
      const message = error
        ? (error as PlanValidationError).message || 'Error al validar el plan de Azure DevOps.'
        : 'Error desconocido al validar el plan en Azure DevOps';
      this.validationError.set(message);
      this.toastService.error(message);
    } finally {
      this.isValidating.set(false);
    }
  }

  private async sendPlanToAzure(): Promise<void> {
    const planId = this.validatedPlan()?.planId;
    if (!planId) return;
    this.isSending.set(true);
    this.sendError.set(null);
    try {
      // El work item ya tiene el título (System.Title): la descripción empieza
      // directamente en el repositorio, sin repetir "Plan de Pruebas: …".
      const description = this.previewHtmlContent().replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>\s*/i, '');
      await this.evidenceService.updateTestPlanFields(
        planId,
        this.testPlanTitle() || `Plan de Pruebas ${planId}`,
        description,
      );
      this.sendCompleted.set(true);
      this.toastService.success(`Plan ${planId} actualizado en Azure DevOps exitosamente`);
    } catch (error) {
      logError('Error al enviar plan a Azure DevOps', error);
      const message = describeError(error, 'Error al actualizar el plan en Azure DevOps.');
      this.sendError.set(message);
      this.toastService.error(message);
    } finally {
      this.isSending.set(false);
    }
  }
}
