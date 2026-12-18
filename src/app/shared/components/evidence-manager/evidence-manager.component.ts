import {
  Component,
  OnDestroy,
  HostListener,
  ElementRef,
  ViewChild,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlanExecution, HUData, TestRun } from '../../models/hu-data.model';
import { EvidenceDownloadModalComponent } from '../evidence-download-modal/evidence-download-modal.component';
import { EvidenceUploadModalComponent, OfficeFormats } from '../evidence-upload-modal/evidence-upload-modal.component';
import { SerenityReportService, SerenityReportRecord } from '@core/export/serenity-report.service';
import { AzureDevOpsEvidenceService } from '@core/integrations/azure-devops-evidence.service';
import { ToastService } from '@core/services/toast.service';
import { errorMessage } from '@shared/utils/error-message';

/** Destino de una carga a Azure: un formato suelto o un paquete con varios formatos. */
export type UploadTarget = 'word' | 'pdf' | 'excel' | 'serenity' | 'bundle';

/**
 * Datos de presentación de cada destino de carga: título, prefijo del nombre por defecto
 * y extensión. Word, PDF y Excel se adjuntan en su formato; solo Serenity va en .zip.
 * "Varios formatos" no lleva extensión: cada archivo agrega la suya.
 */
const UPLOAD_TARGETS: Record<UploadTarget, { label: string; zipPrefix: string; ext: string }> = {
  word: { label: 'Word', zipPrefix: 'Evidencia_Word', ext: '.docx' },
  pdf: { label: 'PDF', zipPrefix: 'Evidencia_PDF', ext: '.pdf' },
  excel: { label: 'Excel', zipPrefix: 'Evidencia_Excel', ext: '.xlsx' },
  serenity: { label: 'reporte Serenity', zipPrefix: 'Reporte_Serenity', ext: '.zip' },
  bundle: { label: 'varios formatos', zipPrefix: 'Evidencia', ext: '' },
};

@Component({
  selector: 'app-evidence-manager',
  standalone: true,
  imports: [CommonModule, FormsModule, EvidenceDownloadModalComponent, EvidenceUploadModalComponent],
  templateUrl: './evidence-manager.component.html',
  styleUrls: ['./evidence-manager.component.css'],
})
export class EvidenceManagerComponent implements OnDestroy {
  private hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private serenityReportService = inject(SerenityReportService);
  private azureEvidence = inject(AzureDevOpsEvidenceService);
  private toastService = inject(ToastService);

  readonly execution = input<PlanExecution | null>(null);
  readonly testRun = input<TestRun | null>(null);
  readonly huData = input<HUData | null>(null);
  /** Test Plan de Azure ya conocido (p. ej. lo indicó el Agente de QA): llena el campo de la carga. */
  readonly prefillPlanId = input('');
  /** Abre la ventana de evidencias en cuanto hay ejecución (al llegar desde el Agente de QA). */
  readonly autoOpen = input(false);
  private autoOpened = false;
  readonly openSerenityHistory = output<void>();
  /** Se emite para descargar el reporte Serenity (.zip) generado. */
  readonly downloadSerenityZip = output<void>();
  /** Se emite cuando el usuario valida un Plan ID de Azure DevOps, para recordarlo y no volver a pedirlo. */
  readonly planValidated = output<{
    planId: string;
    planTitle: string;
  }>();

  /** Referencias a los subcomponentes embebidos (ocultos): reutilizamos su lógica sin duplicarla. */
  @ViewChild('down') down!: EvidenceDownloadModalComponent;
  @ViewChild('up') up!: EvidenceUploadModalComponent;

  showModal = false;
  isProcessing = false;
  processingMessage = '';
  /** Menú ⋮ abierto actualmente (formato), o null si ninguno. */
  activeMenu: 'word' | 'pdf' | 'excel' | 'serenity' | null = null;
  /** Sub-modal de "Cargar a Azure" abierto y el formato (o paquete) que se carga. */
  showUploadModal = false;
  uploadMode: UploadTarget | null = null;

  /** Nombre del adjunto de cada destino: cada formato se carga con su propio nombre. */
  fileNames: Record<UploadTarget, string> = { word: '', pdf: '', excel: '', serenity: '', bundle: '' };
  /** Nombres editados a mano: no se recalculan al cambiar el ID del plan. */
  private editedNames = new Set<UploadTarget>();
  /** Formatos incluidos en el paquete (solo modo 'bundle'). */
  bundleFormats: OfficeFormats = { docx: true, pdf: true, excel: true };

  /** Último reporte Serenity (para mostrar su estado al cargar a Azure). */
  serenityReport: SerenityReportRecord | null = null;
  isLoadingSerenityReport = false;
  private isAttachingSerenity = false;
  private serenityPollTimer: any = null;

  private previousBodyOverflow: string | null = null;
  private lastFocusedElement: HTMLElement | null = null;

  constructor() {
    effect(() => {
      if (!this.autoOpen() || !this.execution() || this.autoOpened) return;
      this.autoOpened = true;
      setTimeout(() => this.openModal());
    });
  }

  ngOnDestroy(): void {
    this.stopSerenityPolling();
    this.unlockBodyScroll();
  }

  /** ¿Hay alguna operación en curso? Combina los estados de ambos subcomponentes. */
  get isBusy(): boolean {
    return (
      this.isProcessing ||
      this.isAttachingSerenity ||
      !!this.down?.isDownloading ||
      !!this.up?.isValidating ||
      !!this.up?.isUploading
    );
  }

  /** Formato de descarga que se está generando actualmente (word|pdf|excel|serenity|null). */
  get downloadingFormat(): 'word' | 'pdf' | 'excel' | 'serenity' | null {
    return this.down?.downloadingFormat ?? null;
  }

  /** ¿El reporte Serenity está listo para cargar a Azure? */
  get serenityReady(): boolean {
    return !!this.serenityReport?.artifactDownloadUrl;
  }

  get serenityPending(): boolean {
    return this.serenityReport?.status === 'pending';
  }

  /** Etiqueta del campo de nombre según el destino (extensión real del adjunto). */
  get fileNameLabel(): string {
    if (!this.uploadMode) return 'Nombre del archivo';
    const ext = UPLOAD_TARGETS[this.uploadMode].ext;
    return ext ? `Nombre del archivo (${ext})` : 'Nombre de los archivos (sin extensión)';
  }

  /** Ayuda bajo el campo de nombre. */
  get fileNameHint(): string {
    return this.uploadMode === 'bundle'
      ? 'Cada formato se adjunta por separado con su extensión (.docx, .pdf, .xlsx).'
      : 'Así aparecerá el adjunto en el plan de pruebas.';
  }

  get fileNamePlaceholder(): string {
    return this.uploadMode ? `${UPLOAD_TARGETS[this.uploadMode].zipPrefix}${UPLOAD_TARGETS[this.uploadMode].ext}` : '';
  }

  get uploadTitle(): string {
    return this.uploadMode ? `Cargar ${UPLOAD_TARGETS[this.uploadMode].label} a Azure` : '';
  }

  get hasBundleFormat(): boolean {
    return this.bundleFormats.docx || this.bundleFormats.pdf || this.bundleFormats.excel;
  }

  /** ¿El sub-modal tiene todo lo necesario para cargar? */
  get canConfirmUpload(): boolean {
    if (this.isBusy || !this.uploadMode || !this.up?.inputPlanId.trim()) return false;
    if (!this.fileNames[this.uploadMode].trim()) return false;
    if (this.uploadMode === 'serenity') return this.serenityReady;
    if (this.uploadMode === 'bundle') return this.hasBundleFormat;
    return !!this.execution();
  }

  openModal(): void {
    if (this.isProcessing) return;
    this.lastFocusedElement = document.activeElement as HTMLElement;
    this.showModal = true;
    const prefill = this.prefillPlanId().trim();
    if (prefill && this.up && !this.up.inputPlanId.trim()) this.up.inputPlanId = prefill;
    this.lockBodyScroll();
    // El estado de Serenity se muestra en su fila, sin abrir ningún sub-modal.
    this.loadSerenityReport();
  }

  /** Cerrar con Escape: sub-modal → menú ⋮ → modal principal. */
  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.showUploadModal) {
      this.closeUploadModal();
      return;
    }
    if (this.activeMenu) {
      this.activeMenu = null;
      return;
    }
    if (this.showModal) this.closeModal();
  }

  /** Cierra el menú ⋮ al hacer clic fuera de él. */
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.activeMenu) return;
    const target = event.target as HTMLElement;
    const wraps = this.hostRef.nativeElement.querySelectorAll('.row-menu-wrap');
    let inside = false;
    wraps.forEach((w) => {
      if (w.contains(target)) inside = true;
    });
    if (!inside) this.activeMenu = null;
  }

  closeModal(): void {
    if (this.isBusy) return;
    this.showModal = false;
    this.showUploadModal = false;
    this.activeMenu = null;
    this.stopSerenityPolling();
    this.unlockBodyScroll();
    this.lastFocusedElement?.focus?.();
    this.lastFocusedElement = null;
  }

  // ── Descargas (reutilizan la lógica del download-modal) ──
  downloadWord(): void {
    this.activeMenu = null;
    this.down?.downloadWord();
  }
  downloadPDF(): void {
    this.activeMenu = null;
    this.down?.downloadPDF();
  }
  downloadExcel(): void {
    this.activeMenu = null;
    this.down?.downloadExcel();
  }

  // ── Reporte Serenity ──
  /** Generar reporte Serenity (dispatch al pipeline). */
  generateSerenity(): void {
    this.activeMenu = null;
    this.down?.downloadSerenity();
  }

  /** Descargar el reporte Serenity (.zip) ya generado. */
  downloadSerenityZipEmit(): void {
    this.activeMenu = null;
    // TODO: The 'emit' function requires a mandatory void argument
    this.downloadSerenityZip.emit();
  }

  // ── Menú ⋮ ──
  toggleMenu(format: 'word' | 'pdf' | 'excel' | 'serenity'): void {
    if (this.isBusy) return;
    this.activeMenu = this.activeMenu === format ? null : format;
  }

  // ── Sub-modal "Cargar a Azure" ──
  openUploadModal(mode: UploadTarget): void {
    if (this.isBusy) return;
    this.activeMenu = null;
    this.uploadMode = mode;
    this.showUploadModal = true;
    if (!this.fileNames[mode].trim()) this.fileNames[mode] = this.defaultFileName(mode);
    if (mode === 'serenity') this.loadSerenityReport();
  }

  closeUploadModal(): void {
    if (this.isBusy) return;
    this.showUploadModal = false;
    this.uploadMode = null;
  }

  /** Al cambiar el ID del plan, actualiza los nombres por defecto que el usuario no editó. */
  onPlanIdChange(): void {
    (Object.keys(this.fileNames) as UploadTarget[]).forEach((t) => {
      if (this.fileNames[t] && !this.editedNames.has(t)) this.fileNames[t] = this.defaultFileName(t);
    });
  }

  onFileNameChange(target: UploadTarget): void {
    this.editedNames.add(target);
  }

  private defaultFileName(target: UploadTarget): string {
    const ref = (this.up?.validatedPlan?.planId || this.up?.inputPlanId || '').trim();
    const { zipPrefix: prefix, ext } = UPLOAD_TARGETS[target];
    return ref ? `${prefix}_${ref}${ext}` : `${prefix}${ext}`;
  }

  /** Carga el último reporte Serenity para mostrar su estado en el sub-modal. */
  async loadSerenityReport(): Promise<void> {
    this.isLoadingSerenityReport = true;
    try {
      const list = await this.serenityReportService.loadHistory(this.execution()?.id);
      this.serenityReport = list[0] || null;
      if (this.serenityReport?.status === 'pending') {
        this.startSerenityPolling();
      } else {
        this.stopSerenityPolling();
      }
    } finally {
      this.isLoadingSerenityReport = false;
    }
  }

  /** Refresco manual del estado del reporte Serenity. */
  async refreshSerenityReport(): Promise<void> {
    if (this.isLoadingSerenityReport) return;
    await this.loadSerenityReport();
  }

  private startSerenityPolling(): void {
    this.stopSerenityPolling();
    this.serenityPollTimer = setInterval(async () => {
      if (!this.serenityReport) {
        this.stopSerenityPolling();
        return;
      }
      const updated = await this.serenityReportService.checkReportStatus(this.serenityReport.id);
      if (updated) this.serenityReport = updated;
      if (this.serenityReport && this.serenityReport.status !== 'pending') {
        this.stopSerenityPolling();
      }
    }, 5000);
  }

  private stopSerenityPolling(): void {
    if (this.serenityPollTimer) {
      clearInterval(this.serenityPollTimer);
      this.serenityPollTimer = null;
    }
  }

  // ── Validación de plan ──
  private async ensurePlanValidated(): Promise<boolean> {
    if (!this.up) return false;
    const planId = (this.up.inputPlanId || '').trim();
    if (!planId) return false;

    const needsValidation = !this.up.planValidated || this.up.validatedPlan?.planId !== planId;
    if (needsValidation) {
      await this.up.validatePlan();
      if (!this.up.planValidated) return false;
    }
    return true;
  }

  /** Publica en DevOps uno o varios formatos Word/PDF/Excel, cada uno como adjunto en su formato. */
  async publishOfficeFormats(formats: OfficeFormats, fileName: string): Promise<void> {
    if (!this.up) return;
    if (!formats.docx && !formats.pdf && !formats.excel) return;
    const ready = await this.ensurePlanValidated();
    if (!ready) return;
    await this.up.startUpload({ formats, fileName });
  }

  /** Carga a Azure el último reporte Serenity generado (sin regenerarlo). */
  async attachSerenity(): Promise<void> {
    const report = this.serenityReport;
    if (!report?.artifactDownloadUrl) return;
    if (!this.up) return;
    const fileName = this.up.sanitizeZipName(this.fileNames.serenity, 'Reporte_Serenity.zip');

    const ready = await this.ensurePlanValidated();
    if (!ready) return;

    // Cierra el sub-modal y deja el aviso de proceso en el modal principal.
    this.showUploadModal = false;
    this.uploadMode = null;

    this.isProcessing = true;
    this.processingMessage = 'Cargando reporte Serenity...';
    try {
      const validated = this.up.validatedPlan!;
      const blob = await this.fetchAsBlob(await this.serenityReportService.getFreshDownloadUrl(report));
      const base64 = await this.blobToBase64(blob);
      await this.azureEvidence.uploadAttachment(
        validated.planId,
        validated.areaPath,
        fileName,
        base64,
        validated.planTitle,
        validated.projectId,
      );
      this.toastService.success(`Reporte Serenity cargado al plan ${validated.planId}`);
    } catch (err) {
      this.toastService.error('Error al cargar el reporte: ' + (errorMessage(err) || 'Error desconocido'));
    } finally {
      this.isProcessing = false;
      this.processingMessage = '';
    }
  }

  /** Acción del botón "Cargar" del sub-modal. */
  async confirmUpload(): Promise<void> {
    const mode = this.uploadMode;
    if (!mode || !this.canConfirmUpload) return;
    if (mode === 'serenity') {
      await this.attachSerenity();
      return;
    }
    const formats: OfficeFormats =
      mode === 'bundle'
        ? { ...this.bundleFormats }
        : { docx: mode === 'word', pdf: mode === 'pdf', excel: mode === 'excel' };
    const fileName = this.fileNames[mode];
    this.closeUploadModal();
    await this.publishOfficeFormats(formats, fileName);
  }

  /** Permite al usuario cambiar el ID de plan tras haberlo validado. */
  changePlan(): void {
    this.up?.resetToPlantId?.();
    this.onPlanIdChange();
  }

  handleOpenSerenityHistory(): void {
    this.showModal = false;
    this.unlockBodyScroll();
    // TODO: The 'emit' function requires a mandatory void argument
    this.openSerenityHistory.emit();
  }

  handlePlanValidated(event: { planId: string; planTitle: string }): void {
    this.planValidated.emit(event);
  }

  setProcessing(event: any): void {
    this.isProcessing = event.isProcessing;
    this.processingMessage = event.message;
  }

  // ── Formato de fechas / estado ──
  formatSerenityDate(iso: string): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return (
      d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    );
  }

  formatSerenityRelative(iso: string): string {
    if (!iso) return '';
    const ts = new Date(iso).getTime();
    if (Number.isNaN(ts)) return '';
    const diffSec = Math.floor((Date.now() - ts) / 1000);
    if (diffSec < 0) return '';
    if (diffSec < 60) return 'hace unos segundos';
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `hace ${mins} min`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `hace ${hours} h`;
    const days = Math.floor(hours / 24);
    if (days === 1) return 'ayer';
    if (days < 30) return `hace ${days} días`;
    return '';
  }

  serenityStatusLabel(status: string): string {
    if (status === 'pending') return 'Generando...';
    if (status === 'completed') return 'Completado';
    if (status === 'error') return 'Error';
    return status;
  }

  private async fetchAsBlob(url: string): Promise<Blob> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`No se pudo descargar el reporte (HTTP ${res.status})`);
    return res.blob();
  }

  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        resolve(result.includes(',') ? result.split(',')[1] : result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  private lockBodyScroll(): void {
    if (typeof document === 'undefined') return;
    if (this.previousBodyOverflow === null) {
      this.previousBodyOverflow = document.body.style.overflow;
    }
    document.body.style.overflow = 'hidden';
  }

  private unlockBodyScroll(): void {
    if (typeof document === 'undefined') return;
    if (this.previousBodyOverflow !== null) {
      document.body.style.overflow = this.previousBodyOverflow;
      this.previousBodyOverflow = null;
    }
  }
}
