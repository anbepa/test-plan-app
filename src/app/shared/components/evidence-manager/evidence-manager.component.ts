import { NgClass, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HUData, PlanExecution } from '@domain/models/hu-data.model';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { formatDateTime, timeAgo } from '@shared/utils/date-time';
import { EvidenceDownloadStore } from './state/evidence-download.store';
import {
  EvidenceFormat,
  OFFICE_FORMATS,
  OfficeFormat,
  UPLOAD_TARGETS,
  UploadTarget,
  zipFileName,
} from './state/evidence-formats';
import { EvidenceUploadStore } from './state/evidence-upload.store';
import { LatestReportStore } from './state/latest-report.store';

/** Descarga las evidencias de una ejecución (Word, PDF, Excel, Serenity) o las carga a un plan de Azure DevOps. */
@Component({
  selector: 'app-evidence-manager',
  imports: [BackdropDirective, FormsModule, NgClass, NgTemplateOutlet],
  providers: [EvidenceDownloadStore, EvidenceUploadStore, LatestReportStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './evidence-manager.component.html',
  styleUrls: ['./styles/modal.scss', './styles/formats.scss', './styles/azure-status.scss'],
  host: {
    '(document:keydown.escape)': 'onEscape()',
    '(document:click)': 'onDocumentClick($event)',
  },
})
export class EvidenceManagerComponent {
  protected readonly documents = inject(EvidenceDownloadStore);
  protected readonly upload = inject(EvidenceUploadStore);
  protected readonly serenity = inject(LatestReportStore);

  readonly execution = input<PlanExecution | null>(null);
  readonly huData = input<HUData | null>(null);
  /** Test Plan de Azure ya conocido (p. ej. lo indicó el Agente de QA): llena el campo de la carga. */
  readonly prefillPlanId = input('');
  /** Abre la ventana en cuanto hay ejecución (al llegar desde el Agente de QA). */
  readonly autoOpen = input(false);
  readonly openSerenityHistory = output<void>();
  readonly downloadSerenityZip = output<void>();
  /** ID del plan validado, para que la pantalla no lo vuelva a pedir. */
  readonly planValidated = output<string>();

  protected readonly officeFormats = OFFICE_FORMATS;
  protected readonly formatDateTime = formatDateTime;
  protected readonly timeAgo = timeAgo;
  protected readonly statusLabel: Record<string, string> = {
    pending: 'Generando...',
    completed: 'Completado',
    error: 'Error',
  };

  readonly isOpen = signal(false);
  /** Fila con el menú ⋮ abierto. */
  readonly openMenu = signal<EvidenceFormat | null>(null);
  readonly isBusy = computed(() => !!this.documents.generating() || !!this.upload.busyText());

  private readonly source = computed(() => {
    const execution = this.execution();
    return execution && { execution, hu: this.huData() };
  });

  // ── Ventana "Cargar a Azure" ──
  readonly target = signal<UploadTarget | null>(null);
  readonly bundle = signal<OfficeFormat[]>(OFFICE_FORMATS.map((format) => format.id));
  /** Nombres que escribió el usuario; los demás se arman con el ID del plan. */
  private readonly customNames = signal<Partial<Record<UploadTarget, string>>>({});

  protected readonly fileName = computed(() => {
    const target = this.target();
    if (!target) return '';
    const { prefix, ext } = UPLOAD_TARGETS[target];
    const planId = this.upload.planId().trim();
    return this.customNames()[target] ?? `${prefix}${planId && `_${planId}`}${ext}`;
  });

  protected readonly form = computed(() => {
    const target = this.target();
    if (!target) return null;
    const { label, prefix, ext } = UPLOAD_TARGETS[target];
    const isBundle = target === 'bundle';
    return {
      target,
      title: `Cargar ${label} a Azure`,
      placeholder: `${prefix}${ext}`,
      nameLabel: isBundle ? 'Nombre de los archivos (sin extensión)' : `Nombre del archivo (${ext})`,
      nameHint: isBundle
        ? 'Cada formato se adjunta por separado con su extensión (.docx, .pdf, .xlsx).'
        : 'Así aparecerá el adjunto en el plan de pruebas.',
    };
  });

  protected readonly canUpload = computed(() => {
    if (this.isBusy() || !this.upload.planId().trim() || !this.fileName().trim()) return false;
    if (this.target() === 'serenity') return this.serenity.isReady();
    return !!this.execution() && (this.target() !== 'bundle' || this.bundle().length > 0);
  });

  private wasAutoOpened = false;
  private previousFocus: HTMLElement | null = null;
  private previousOverflow: string | null = null;

  constructor() {
    effect(() => {
      if (!this.autoOpen() || !this.execution() || this.wasAutoOpened) return;
      this.wasAutoOpened = true;
      setTimeout(() => this.open());
    });
    inject(DestroyRef).onDestroy(() => this.unlockScroll());
  }

  open(): void {
    if (this.upload.busyText()) return;
    this.previousFocus = document.activeElement as HTMLElement;
    this.isOpen.set(true);
    this.upload.forgetPlan();
    this.upload.planId.set(this.prefillPlanId().trim());
    this.lockScroll();
    void this.serenity.load(this.execution()?.id);
  }

  close(): void {
    if (this.isBusy()) return;
    this.isOpen.set(false);
    this.target.set(null);
    this.openMenu.set(null);
    this.serenity.stopPolling();
    this.unlockScroll();
    this.previousFocus?.focus?.();
    this.previousFocus = null;
  }

  /** Escape cierra lo que esté más adelante: la carga, el menú ⋮ o la ventana. */
  onEscape(): void {
    if (this.target()) this.closeUpload();
    else if (this.openMenu()) this.openMenu.set(null);
    else if (this.isOpen()) this.close();
  }

  onDocumentClick(event: MouseEvent): void {
    if (this.openMenu() && !(event.target as HTMLElement).closest('.row-menu-wrap')) this.openMenu.set(null);
  }

  toggleMenu(format: EvidenceFormat): void {
    if (!this.isBusy()) this.openMenu.update((open) => (open === format ? null : format));
  }

  // ── Descargar ──

  download(format: OfficeFormat): void {
    const source = this.source();
    if (source) void this.documents.download(format, source);
  }

  async generateSerenity(): Promise<void> {
    this.openMenu.set(null);
    const execution = this.execution();
    if (!execution || !(await this.documents.generateSerenity(execution))) return;
    // Se abre el historial para seguir el reporte recién enviado.
    this.close();
    this.openSerenityHistory.emit();
  }

  // ── Cargar a Azure ──

  openUpload(target: UploadTarget): void {
    if (this.isBusy()) return;
    this.openMenu.set(null);
    this.target.set(target);
    if (!this.customNames()[target]?.trim()) this.rename(undefined);
    if (target === 'serenity') void this.serenity.load(this.execution()?.id);
  }

  closeUpload(): void {
    if (!this.isBusy()) this.target.set(null);
  }

  /** `undefined` vuelve al nombre que se arma con el ID del plan. */
  rename(name: string | undefined): void {
    this.customNames.update((names) => ({ ...names, [this.target()!]: name }));
  }

  toggleBundleFormat(format: OfficeFormat, included: boolean): void {
    this.bundle.update((formats) => [...formats.filter((id) => id !== format), ...(included ? [format] : [])]);
  }

  async confirmUpload(): Promise<void> {
    const target = this.target();
    if (!target || !this.canUpload()) return;
    const fileName = this.fileName();
    if (target === 'serenity') {
      const plan = await this.validatePlan();
      if (!plan) return;
      this.closeUpload();
      await this.upload.uploadSerenity(plan, this.serenity.report()!, zipFileName(fileName));
      return;
    }
    this.closeUpload();
    const plan = await this.validatePlan();
    if (!plan) return;
    const formats = target === 'bundle' ? this.bundle() : [target];
    await this.upload.uploadDocuments(plan, formats, fileName, this.source()!);
  }

  private async validatePlan() {
    const plan = await this.upload.validatePlan();
    if (plan) this.planValidated.emit(plan.planId);
    return plan;
  }

  // ── La página no se desplaza detrás de la ventana ──

  private lockScroll(): void {
    this.previousOverflow ??= document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }

  private unlockScroll(): void {
    if (this.previousOverflow === null) return;
    document.body.style.overflow = this.previousOverflow;
    this.previousOverflow = null;
  }
}
