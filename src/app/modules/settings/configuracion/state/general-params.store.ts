import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ToastService } from '@core/services/toast.service';
import {
  GeneralSectionsConfig,
  GeneralSectionsConfigService,
  GeneralSectionsMeta,
} from '@domain/usecases/settings-sync/general-sections-config.service';
import {
  DEFAULT_PLAN_TITLE_TEMPLATE,
  PLAN_TITLE_PLACEHOLDERS,
  buildPlanTitle,
  validatePlanTitleTemplate,
} from '@shared/utils/plan-title';

interface TeamRow {
  role: string;
  name: string;
}

/** Parámetros globales de los planes: nombre, repositorio y equipo. */
@Injectable()
export class GeneralParamsStore {
  private readonly toastService = inject(ToastService);
  private readonly generalSectionsConfigService = inject(GeneralSectionsConfigService);
  private readonly paramsDestroyRef = inject(DestroyRef);

  readonly repositoryLink = signal('');
  readonly teamRows = signal<TeamRow[]>([]);
  /** Plantilla del nombre del test plan ({HU}, {SPRINT}); se guarda en la BD. */
  readonly planTitleTemplate = signal('');
  readonly defaultPlanTitleTemplate = DEFAULT_PLAN_TITLE_TEMPLATE;
  readonly planTitlePlaceholders = PLAN_TITLE_PLACEHOLDERS;
  /** Origen de los parámetros mostrados (BD, solo este navegador o valores por defecto). */
  readonly generalMeta = signal<GeneralSectionsMeta>({ source: 'defaults', updatedAt: null });
  readonly savingGeneral = signal(false);
  /** Mensajes propios de Parámetros globales (no se mezclan con los de Azure DevOps). */
  readonly generalInfoMessage = signal<string | null>(null);
  readonly generalErrorMessage = signal<string | null>(null);
  /** Último estado guardado/cargado, para detectar cambios sin guardar. */
  private readonly generalSnapshot = signal('');

  readonly hasTeamRows = computed(() => this.teamRows().length > 0);

  addTeamRow(): void {
    this.teamRows.set([...this.teamRows(), { role: '', name: '' }]);
  }

  updateTeamRow(index: number, change: Partial<TeamRow>): void {
    this.teamRows.set(this.teamRows().map((row, i) => (i === index ? { ...row, ...change } : row)));
  }

  removeTeamRow(index: number): void {
    this.teamRows.set(this.teamRows().filter((_, i) => i !== index));
    if (this.teamRows().length === 0) {
      this.addTeamRow();
    }
  }

  private parseTeamContent(content: string): TeamRow[] {
    const raw = (content || '').trim();
    if (!raw) {
      return [{ role: '', name: '' }];
    }
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const idx = line.lastIndexOf(':');
        if (idx === -1) {
          return { role: line, name: '' };
        }
        return { role: line.slice(0, idx).trim(), name: line.slice(idx + 1).trim() };
      });
  }

  private serializeTeamRows(): string {
    return this.teamRows()
      .map((r) => ({ role: (r.role || '').trim(), name: (r.name || '').trim() }))
      .filter((r) => r.role || r.name)
      .map((r) => (r.name ? `${r.role}: ${r.name}` : r.role))
      .join('\n');
  }

  /** true si hay cambios en repositorio o equipo que aún no se guardaron. */
  readonly generalDirty = computed(() => this.currentGeneralState() !== this.generalSnapshot());

  /** Texto del estado de persistencia de los parámetros. */
  readonly generalStatusText = computed(() => {
    const generalMeta = this.generalMeta();
    if (generalMeta.source === 'database') {
      const when = generalMeta.updatedAt ? new Date(generalMeta.updatedAt) : null;
      return when && !isNaN(when.getTime())
        ? `Guardado en tu cuenta · ${when.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })}`
        : 'Guardado en tu cuenta';
    }
    if (generalMeta.source === 'local') {
      return 'Guardado solo en este navegador: pulsa Guardar para guardarlo en tu cuenta';
    }
    return 'Valores por defecto: aún no has guardado los tuyos';
  });

  private currentGeneralState(): string {
    return JSON.stringify({
      repo: this.repositoryLink().trim(),
      team: this.serializeTeamRows(),
      title: this.planTitleTemplate().trim(),
    });
  }

  readonly planTitleTemplateError = computed<string | null>(() => validatePlanTitleTemplate(this.planTitleTemplate()));

  /** Ejemplo con una HU y sprint reales de muestra. */
  readonly planTitlePreview = computed(() => buildPlanTitle(this.planTitleTemplate(), '7932235', 'Sprint 256'));

  async saveGeneralSectionsConfig(): Promise<void> {
    this.generalInfoMessage.set(null);
    this.generalErrorMessage.set(null);
    const repositoryLink = this.repositoryLink().trim();

    if (!repositoryLink) {
      this.generalErrorMessage.set('El repositorio de pruebas es obligatorio.');
      return;
    }

    const titleError = this.planTitleTemplateError();
    if (titleError) {
      this.generalErrorMessage.set(titleError);
      return;
    }
    // Vacío = plantilla por defecto.
    const planTitleTemplate = this.planTitleTemplate().trim() || DEFAULT_PLAN_TITLE_TEMPLATE;

    const incomplete = this.teamRows().findIndex((r) => !!(r.role || '').trim() !== !!(r.name || '').trim());
    if (incomplete !== -1) {
      this.generalErrorMessage.set(`Completa el rol y el nombre del integrante ${incomplete + 1}.`);
      return;
    }

    const teamContent = this.serializeTeamRows();
    if (!teamContent) {
      this.generalErrorMessage.set('Agrega al menos un integrante al equipo de trabajo.');
      return;
    }

    this.savingGeneral.set(true);
    try {
      const result = await this.generalSectionsConfigService.saveConfig({
        repositoryLink,
        teamContent,
        planTitleTemplate,
      });
      this.applyGeneralConfig(result.config);
      if (result.savedToDatabase) {
        this.generalInfoMessage.set('Parámetros guardados en tu cuenta.');
        this.toastService.success('Parámetros globales guardados.');
      } else {
        this.generalErrorMessage.set(
          `Se guardaron solo en este navegador: no fue posible guardarlos en tu cuenta (${result.error || 'error desconocido'}).`,
        );
        this.toastService.error('No se pudieron guardar los parámetros en tu cuenta.');
      }
    } finally {
      this.savingGeneral.set(false);
    }
  }

  private applyGeneralConfig(config: GeneralSectionsConfig): void {
    this.repositoryLink.set(config.repositoryLink);
    this.planTitleTemplate.set(config.planTitleTemplate);
    this.teamRows.set(this.parseTeamContent(config.teamContent));
    this.generalSnapshot.set(this.currentGeneralState());
  }

  loadGeneralSectionsConfig(): void {
    this.applyGeneralConfig(this.generalSectionsConfigService.getConfig());
    // Al terminar la carga desde la BD se actualizan los campos, salvo que el usuario ya los esté editando.
    this.generalSectionsConfigService.config$.pipe(takeUntilDestroyed(this.paramsDestroyRef)).subscribe((config) => {
      if (!this.generalDirty() && !this.savingGeneral()) this.applyGeneralConfig(config);
    });
    this.generalSectionsConfigService.meta$
      .pipe(takeUntilDestroyed(this.paramsDestroyRef))
      .subscribe((meta) => this.generalMeta.set(meta));
  }
}
