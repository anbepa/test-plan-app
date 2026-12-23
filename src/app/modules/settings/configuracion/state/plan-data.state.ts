import {
  DEFAULT_PLAN_TITLE_TEMPLATE,
  PLAN_TITLE_PLACEHOLDERS,
  buildPlanTitle,
  validatePlanTitleTemplate,
} from '@shared/utils/plan-title';
import { inject } from '@angular/core';
import { Subscription } from 'rxjs';
import {
  GeneralSectionsConfig,
  GeneralSectionsConfigService,
  GeneralSectionsMeta,
} from '@domain/usecases/settings-sync/general-sections-config.service';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import { PlanSettingsService } from '@domain/usecases/plan/plan-settings.service';
import { EMPTY_RISK_MATRIX, RiskMatrixConfig } from '@domain/usecases/plan/risk-matrix';
import { errorMessage } from '@shared/utils/error-message';

import { GithubModelsState } from './github-models.state';

/** Datos de los planes: parámetros globales, células y matriz de riesgos. */
export abstract class PlanDataState extends GithubModelsState {
  private generalSectionsConfigService = inject(GeneralSectionsConfigService);
  private cellsConfigService = inject(CellsConfigService);
  private planSettings = inject(PlanSettingsService);
  repositoryLink = '';
  teamContent = '';
  teamRows: Array<{ role: string; name: string }> = [];
  /** Plantilla del nombre del test plan ({HU}, {SPRINT}); se guarda en la BD. */
  planTitleTemplate = '';
  readonly defaultPlanTitleTemplate = DEFAULT_PLAN_TITLE_TEMPLATE;
  readonly planTitlePlaceholders = PLAN_TITLE_PLACEHOLDERS;
  /** Origen de los parámetros mostrados (BD, solo este navegador o valores por defecto). */
  generalMeta: GeneralSectionsMeta = { source: 'defaults', updatedAt: null };
  savingGeneral = false;
  /** Mensajes propios de Parámetros globales (no se mezclan con los de Azure DevOps). */
  generalInfoMessage: string | null = null;
  generalErrorMessage: string | null = null;
  /** Último estado guardado/cargado, para detectar cambios sin guardar. */
  private generalSnapshot = '';
  protected generalSubs: Subscription[] = [];
  isResetCellsConfirmOpen = false;

  // ── Estado CRUD de "Nombre Célula" ──
  cellRows: string[] = [];
  savingCells = false;
  cellsInfoMessage: string | null = null;
  cellsErrorMessage: string | null = null;

  // Matriz de riesgos (pestaña Riesgos del plan en Azure)
  riskMatrix: RiskMatrixConfig = { ...EMPTY_RISK_MATRIX };
  savingRisk = false;
  riskInfoMessage: string | null = null;
  riskErrorMessage: string | null = null;

  async loadRiskMatrix(): Promise<void> {
    try {
      this.riskMatrix = await this.planSettings.loadRiskMatrix();
    } catch {
      /* sin parámetros guardados */
    }
  }

  async saveRiskMatrix(): Promise<void> {
    this.riskInfoMessage = null;
    this.riskErrorMessage = null;
    const config: RiskMatrixConfig = {
      appCode: this.riskMatrix.appCode.trim(),
      repositoryName: this.riskMatrix.repositoryName.trim(),
      repositoryTable: this.riskMatrix.repositoryTable.trim(),
      responsible: this.riskMatrix.responsible.trim(),
    };
    if (!config.appCode || !config.responsible) {
      this.riskErrorMessage = 'El código de aplicación y el responsable son obligatorios.';
      return;
    }
    this.savingRisk = true;
    try {
      await this.planSettings.saveRiskMatrix(config);
      this.riskMatrix = config;
      this.riskInfoMessage = 'Datos de la matriz de riesgos guardados.';
    } catch (error) {
      this.riskErrorMessage = errorMessage(error) || 'No se pudieron guardar los datos.';
    } finally {
      this.savingRisk = false;
    }
  }

  get hasTeamRows(): boolean {
    return this.teamRows.length > 0;
  }

  get hasCellRows(): boolean {
    return this.cellRows.length > 0;
  }

  addTeamRow(): void {
    this.teamRows.push({ role: '', name: '' });
  }

  removeTeamRow(index: number): void {
    this.teamRows.splice(index, 1);
    if (this.teamRows.length === 0) {
      this.addTeamRow();
    }
  }

  private parseTeamContent(content: string): Array<{ role: string; name: string }> {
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
    return this.teamRows
      .map((r) => ({ role: (r.role || '').trim(), name: (r.name || '').trim() }))
      .filter((r) => r.role || r.name)
      .map((r) => (r.name ? `${r.role}: ${r.name}` : r.role))
      .join('\n');
  }

  /** true si hay cambios en repositorio o equipo que aún no se guardaron. */
  get generalDirty(): boolean {
    return this.currentGeneralState() !== this.generalSnapshot;
  }

  /** Texto del estado de persistencia de los parámetros. */
  get generalStatusText(): string {
    if (this.generalMeta.source === 'database') {
      const when = this.generalMeta.updatedAt ? new Date(this.generalMeta.updatedAt) : null;
      return when && !isNaN(when.getTime())
        ? `Guardado en tu cuenta · ${when.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })}`
        : 'Guardado en tu cuenta';
    }
    if (this.generalMeta.source === 'local') {
      return 'Guardado solo en este navegador: pulsa Guardar para guardarlo en tu cuenta';
    }
    return 'Valores por defecto: aún no has guardado los tuyos';
  }

  private currentGeneralState(): string {
    return JSON.stringify({
      repo: this.repositoryLink.trim(),
      team: this.serializeTeamRows(),
      title: this.planTitleTemplate.trim(),
    });
  }

  get planTitleTemplateError(): string | null {
    return validatePlanTitleTemplate(this.planTitleTemplate);
  }

  /** Ejemplo con una HU y sprint reales de muestra. */
  get planTitlePreview(): string {
    return buildPlanTitle(this.planTitleTemplate, '7932235', 'Sprint 256');
  }

  insertPlanTitleToken(token: string): void {
    const el = document.getElementById('planTitleTemplate') as HTMLInputElement | null;
    const value = this.planTitleTemplate || '';
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    this.planTitleTemplate = value.slice(0, start) + token + value.slice(end);
    setTimeout(() => {
      el?.focus();
      const pos = start + token.length;
      el?.setSelectionRange(pos, pos);
    });
  }

  async saveGeneralSectionsConfig(): Promise<void> {
    this.generalInfoMessage = null;
    this.generalErrorMessage = null;
    const repositoryLink = this.repositoryLink.trim();

    if (!repositoryLink) {
      this.generalErrorMessage = 'El repositorio de pruebas es obligatorio.';
      return;
    }

    const titleError = this.planTitleTemplateError;
    if (titleError) {
      this.generalErrorMessage = titleError;
      return;
    }
    // Vacío = plantilla por defecto.
    const planTitleTemplate = this.planTitleTemplate.trim() || DEFAULT_PLAN_TITLE_TEMPLATE;

    const incomplete = this.teamRows.findIndex((r) => !!(r.role || '').trim() !== !!(r.name || '').trim());
    if (incomplete !== -1) {
      this.generalErrorMessage = `Completa el rol y el nombre del integrante ${incomplete + 1}.`;
      return;
    }

    const teamContent = this.serializeTeamRows();
    if (!teamContent) {
      this.generalErrorMessage = 'Agrega al menos un integrante al equipo de trabajo.';
      return;
    }

    this.savingGeneral = true;
    try {
      const result = await this.generalSectionsConfigService.saveConfig({
        repositoryLink,
        teamContent,
        planTitleTemplate,
      });
      this.applyGeneralConfig(result.config);
      if (result.savedToDatabase) {
        this.generalInfoMessage = 'Parámetros guardados en tu cuenta.';
        this.toastService.success('Parámetros globales guardados.');
      } else {
        this.generalErrorMessage = `Se guardaron solo en este navegador: no fue posible guardarlos en tu cuenta (${result.error || 'error desconocido'}).`;
        this.toastService.error('No se pudieron guardar los parámetros en tu cuenta.');
      }
    } finally {
      this.savingGeneral = false;
    }
  }

  private applyGeneralConfig(config: GeneralSectionsConfig): void {
    this.repositoryLink = config.repositoryLink;
    this.planTitleTemplate = config.planTitleTemplate;
    this.teamContent = config.teamContent;
    this.teamRows = this.parseTeamContent(config.teamContent);
    this.generalSnapshot = this.currentGeneralState();
  }

  protected loadGeneralSectionsConfig(): void {
    this.applyGeneralConfig(this.generalSectionsConfigService.getConfig());
    // Al terminar la carga desde la BD se actualizan los campos, salvo que el usuario ya los esté editando.
    this.generalSubs.push(
      this.generalSectionsConfigService.config$.subscribe((config) => {
        if (!this.generalDirty && !this.savingGeneral) this.applyGeneralConfig(config);
      }),
      this.generalSectionsConfigService.meta$.subscribe((meta) => (this.generalMeta = meta)),
    );
  }

  // ── CRUD "Nombre Célula" ─────────────────────────────────────────────
  protected loadCellsConfig(): void {
    const cells = this.cellsConfigService.getCurrent();
    this.cellRows = cells.length ? [...cells] : this.cellsConfigService.getDefaults();
    // Refrescar cuando el servicio actualice (login / carga desde BD).
    // Se guarda en generalSubs para cancelarla en ngOnDestroy (cells$ nunca completa).
    this.generalSubs.push(
      this.cellsConfigService.cells$.subscribe((list) => {
        // Solo reflejamos cambios externos si el usuario no está editando manualmente.
        if (!this.savingCells) {
          this.cellRows = list.length ? [...list] : this.cellsConfigService.getDefaults();
        }
      }),
    );
  }

  addCellRow(): void {
    this.cellRows.push('');
  }

  removeCellRow(index: number): void {
    this.cellRows.splice(index, 1);
    if (this.cellRows.length === 0) {
      this.addCellRow();
    }
  }

  private normalizeCellRows(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of this.cellRows) {
      const value = (raw || '').trim();
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
    }
    return out;
  }

  saveCellsConfig(): void {
    this.cellsInfoMessage = null;
    this.cellsErrorMessage = null;

    const cells = this.normalizeCellRows();
    if (!cells.length) {
      this.cellsErrorMessage = 'Debes definir al menos una célula.';
      return;
    }

    this.savingCells = true;
    this.cellsConfigService
      .saveForCurrentUser(cells)
      .then((saved) => {
        this.cellRows = [...saved];
        this.cellsInfoMessage = 'Lista de células guardada correctamente.';
        this.toastService.success('Nombre Célula actualizado.');
      })
      .catch((error: unknown) => {
        this.cellsErrorMessage = this.getErrorMessage(error, 'No se pudo guardar la lista de células.');
        this.toastService.error(this.cellsErrorMessage);
      })
      .finally(() => {
        this.savingCells = false;
      });
  }

  openResetCellsConfirm(): void {
    this.isResetCellsConfirmOpen = true;
  }

  confirmResetCells(): void {
    this.isResetCellsConfirmOpen = false;
    this.resetCellsConfig();
  }

  resetCellsConfig(): void {
    this.cellsInfoMessage = null;
    this.cellsErrorMessage = null;

    this.savingCells = true;
    this.cellsConfigService
      .resetForCurrentUser()
      .then((defaults) => {
        this.cellRows = [...defaults];
        this.cellsInfoMessage = 'Lista restaurada a los valores por defecto.';
        this.toastService.success('Nombre Célula restaurado.');
      })
      .catch((error: unknown) => {
        this.cellsErrorMessage = this.getErrorMessage(error, 'No se pudo restaurar la lista de células.');
        this.toastService.error(this.cellsErrorMessage);
      })
      .finally(() => {
        this.savingCells = false;
      });
  }
}
