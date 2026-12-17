import {
  DEFAULT_PLAN_TITLE_TEMPLATE,
  PLAN_TITLE_PLACEHOLDERS,
  buildPlanTitle,
  validatePlanTitleTemplate,
} from '@shared/utils/plan-title';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';
import { Subscription, timer } from 'rxjs';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { AzureDevOpsIntegrationService } from '@core/integrations/azure-devops-integration.service';
import { AzureDevOpsConnectionResponse, AzureDevOpsConnectionView } from '@shared/models/azure-devops.model';
import { GitHubModelsIntegrationService } from '@core/integrations/github-models-integration.service';
import {
  GitHubModelsConnectionResponse,
  GitHubModelsConnectionView,
  GitHubModel,
} from '@shared/models/github-models.model';
import { AiProvidersService } from '@core/ai/ai-providers.service';
import { ToastService } from '@core/services/toast.service';
import {
  GeneralSectionsConfig,
  GeneralSectionsConfigService,
  GeneralSectionsMeta,
} from '@core/services/general-sections-config.service';
import { CellsConfigService } from '@core/services/cells-config.service';
import { AzureReposService } from '@core/integrations/azure-repos.service';
import { CodeIndexPlan, GithubCodeConnection } from '@shared/models/code-agent.model';
import { firstValueFrom } from 'rxjs';
import { PlanSettingsService } from '@core/plan/plan-settings.service';
import { EMPTY_RISK_MATRIX, RiskMatrixConfig } from '@core/plan/risk-matrix';
import { ActivatedRoute } from '@angular/router';
import {
  HU_AGENT_PROMPT_LIMITS,
  HuAgentPrompt,
  HuAgentPromptsService,
  newPromptId,
} from '@core/ai/hu-agent-prompts.service';
import { errorMessage } from '@shared/utils/error-message';

@Component({
  selector: 'app-configuracion',
  standalone: true,
  imports: [CommonModule, FormsModule, ConfirmationModalComponent],
  templateUrl: './configuracion.component.html',
  styleUrl: './configuracion.component.css',
})
export class ConfiguracionComponent implements OnInit, OnDestroy {
  private azureService = inject(AzureDevOpsIntegrationService);
  private githubModelsService = inject(GitHubModelsIntegrationService);
  private aiProvidersService = inject(AiProvidersService);
  private toastService = inject(ToastService);
  private generalSectionsConfigService = inject(GeneralSectionsConfigService);
  private cellsConfigService = inject(CellsConfigService);
  private codeReposService = inject(AzureReposService);
  private planSettings = inject(PlanSettingsService);
  private huAgentPrompts = inject(HuAgentPromptsService);
  private route = inject(ActivatedRoute);

  organization = 'GrupoBancolombia';
  personalAccessToken = '';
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
  private generalSubs: Subscription[] = [];
  isResetCellsConfirmOpen = false;

  connection: AzureDevOpsConnectionView | null = null;

  loadingConnection = false;
  savingConnection = false;
  validatingConnection = false;
  disconnectingConnection = false;

  // ── Estado GitHub Models (Copilot) ──────────────────────────────────
  githubEnabled = false;
  githubSelectedModel = '';
  githubModels: GitHubModel[] = [];
  githubConnection: GitHubModelsConnectionView | null = null;

  loadingGithub = false;
  validatingGithub = false;
  disconnectingGithub = false;
  loadingGithubModels = false;

  // ── Estado del Device Flow OAuth ──
  githubConnecting = false; // true mientras dura el flujo de autorización
  githubUserCode = ''; // código que el usuario debe pegar en GitHub
  githubVerificationUri = ''; // URL de GitHub para autorizar
  private githubPollSub: Subscription | null = null;
  private githubDeviceCode = '';

  githubInfoMessage: string | null = null;
  githubErrorMessage: string | null = null;

  infoMessage: string | null = null;
  errorMessage: string | null = null;

  isDisconnectConfirmOpen = false;
  disconnectTarget: 'azure' | 'github' | null = null;
  disconnectConfirmTitle = 'Confirmar desconexión';
  disconnectConfirmMessage = '¿Estás seguro de que deseas desconectar esta integración?';

  accordionOpen: Record<
    'azure' | 'githubCode' | 'github' | 'global' | 'status' | 'cells' | 'risk' | 'prompts',
    boolean
  > = {
    azure: true,
    risk: false,
    githubCode: false,
    github: false,
    global: false,
    status: false,
    cells: false,
    prompts: false,
  };

  // ── GitHub como origen del código de la HU ──
  githubCode: GithubCodeConnection | null = null;
  githubCodeOwner = '';
  githubCodeFilter = '';
  githubCodeToken = '';
  showGithubCodeToken = false;
  githubCodeBusy = false;
  githubCodeInfo: string | null = null;
  githubCodeError: string | null = null;

  // ── Índice de código del aplicativo (búsqueda sin el límite de GitHub) ──
  indexPrefix = '';
  indexPlan: CodeIndexPlan | null = null;
  indexBusy = false;
  indexProgress: string | null = null;
  indexError: string | null = null;

  // ── Estado exclusivo de UI (no afecta la lógica de negocio) ──
  showPat = false;
  deviceCodeCopied = false;
  githubMenuOpen = false;

  // ── Estado CRUD de "Nombre Célula" ──
  cellRows: string[] = [];
  savingCells = false;
  cellsInfoMessage: string | null = null;
  cellsErrorMessage: string | null = null;

  // ── Prompts del agente de la HU (botones del chat), por usuario en hu_agent_prompts ──
  readonly promptLimits = HU_AGENT_PROMPT_LIMITS;
  promptRows: HuAgentPrompt[] = [];
  loadingPrompts = false;
  savingPrompts = false;
  promptsInfoMessage: string | null = null;
  promptsErrorMessage: string | null = null;
  isResetPromptsConfirmOpen = false;

  async loadHuAgentPrompts(): Promise<void> {
    this.loadingPrompts = true;
    try {
      this.promptRows = (await this.huAgentPrompts.load(true)).map((p) => ({ ...p }));
    } finally {
      this.loadingPrompts = false;
    }
  }

  addPrompt(): void {
    if (this.promptRows.length >= HU_AGENT_PROMPT_LIMITS.maxPrompts) return;
    this.promptRows = [...this.promptRows, { id: newPromptId(), label: '', text: '', deep: true }];
    this.promptsInfoMessage = null;
  }

  removePrompt(index: number): void {
    this.promptRows = this.promptRows.filter((_, i) => i !== index);
    this.promptsInfoMessage = null;
  }

  movePrompt(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= this.promptRows.length) return;
    const rows = [...this.promptRows];
    [rows[index], rows[target]] = [rows[target], rows[index]];
    this.promptRows = rows;
    this.promptsInfoMessage = null;
  }

  async saveHuAgentPrompts(): Promise<void> {
    this.promptsInfoMessage = null;
    this.promptsErrorMessage = null;
    const incomplete = this.promptRows.findIndex((p) => !p.label.trim() || !p.text.trim());
    if (incomplete >= 0) {
      this.promptsErrorMessage = `El prompt ${incomplete + 1} necesita nombre del botón y texto.`;
      return;
    }
    this.savingPrompts = true;
    try {
      this.promptRows = (await this.huAgentPrompts.save(this.promptRows)).map((p) => ({ ...p }));
      this.promptsInfoMessage = 'Prompts guardados. Ya aparecen en el chat del agente de la HU.';
    } catch (error) {
      this.promptsErrorMessage = `No se pudieron guardar: ${errorMessage(error) || error}`;
    } finally {
      this.savingPrompts = false;
    }
  }

  async confirmResetPrompts(): Promise<void> {
    this.isResetPromptsConfirmOpen = false;
    this.promptsInfoMessage = null;
    this.promptsErrorMessage = null;
    this.savingPrompts = true;
    try {
      this.promptRows = (await this.huAgentPrompts.reset()).map((p) => ({ ...p }));
      this.promptsInfoMessage = 'Se restauraron los 4 prompts predeterminados.';
    } catch (error) {
      this.promptsErrorMessage = `No se pudieron restaurar: ${errorMessage(error) || error}`;
    } finally {
      this.savingPrompts = false;
    }
  }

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

  ngOnInit(): void {
    this.fetchConnection();
    this.fetchGithubConnection();
    this.fetchGithubCode();
    this.loadGeneralSectionsConfig();
    this.loadCellsConfig();
    this.loadRiskMatrix();
    void this.loadHuAgentPrompts();
    // Desde el chat del agente ("Editar") se llega con ?seccion=prompts.
    if (this.route.snapshot.queryParamMap.get('seccion') === 'prompts') {
      this.toggleSection('prompts');
      setTimeout(
        () => document.getElementById('toggle-prompts')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        100,
      );
    }
  }

  ngOnDestroy(): void {
    this.stopGithubPolling();
    this.generalSubs.forEach((sub) => sub.unsubscribe());
  }

  toggleSection(section: 'azure' | 'githubCode' | 'github' | 'global' | 'status' | 'cells' | 'risk' | 'prompts'): void {
    const shouldOpen = !this.accordionOpen[section];

    (
      Object.keys(this.accordionOpen) as Array<
        'azure' | 'githubCode' | 'github' | 'global' | 'status' | 'cells' | 'risk' | 'prompts'
      >
    ).forEach((key) => (this.accordionOpen[key] = false));

    this.accordionOpen[section] = shouldOpen;
  }

  get isBusy(): boolean {
    return this.loadingConnection || this.savingConnection || this.validatingConnection || this.disconnectingConnection;
  }

  // ── Helpers de presentación ─────────────────────────────────────────
  /** Alterna la visibilidad del PAT en el input (solo UI). */
  togglePatVisibility(): void {
    this.showPat = !this.showPat;
  }

  /** Copia el código del Device Flow al portapapeles y muestra confirmación. */
  copyDeviceCode(): void {
    if (!this.githubUserCode) {
      return;
    }
    navigator.clipboard
      ?.writeText(this.githubUserCode)
      .then(() => {
        this.deviceCodeCopied = true;
        setTimeout(() => (this.deviceCodeCopied = false), 2000);
      })
      .catch(() => this.toastService.error('No se pudo copiar el código.'));
  }

  /** Abre/cierra el menú secundario (•••) de GitHub Models (solo UI). */
  toggleGithubMenu(): void {
    this.githubMenuOpen = !this.githubMenuOpen;
  }

  /** Cierra el menú secundario (•••) de GitHub Models (solo UI). */
  closeGithubMenu(): void {
    this.githubMenuOpen = false;
  }

  /** Resumen corto que se muestra en la cabecera de cada sección. */
  sectionSummary(section: 'azure' | 'githubCode' | 'github' | 'global' | 'cells' | 'risk' | 'prompts'): string {
    switch (section) {
      case 'azure':
        return this.connection ? this.connection.organization : 'Sin configurar';
      case 'githubCode':
        return this.githubCode ? this.githubCode.owner : 'Sin configurar';
      case 'github':
        return this.githubConnection ? (this.githubEnabled ? 'Activo como proveedor' : 'Inactivo') : 'Sin conectar';
      case 'global':
        return `${this.teamRows.length} integrante${this.teamRows.length === 1 ? '' : 's'}`;
      case 'cells':
        return `${this.cellRows.length} célula${this.cellRows.length === 1 ? '' : 's'}`;
      case 'risk':
        return this.riskMatrix.appCode.trim() ? this.riskMatrix.appCode.trim() : 'Sin configurar';
      case 'prompts':
        return `${this.promptRows.length} prompt${this.promptRows.length === 1 ? '' : 's'}`;
      default:
        return '';
    }
  }

  fetchGithubCode(): void {
    this.codeReposService.getGithubConnection().subscribe({
      next: (connection) => this.applyGithubCode(connection),
      error: () => {
        this.githubCode = null;
      },
    });
  }

  private applyGithubCode(connection: GithubCodeConnection | null): void {
    this.githubCode = connection;
    this.githubCodeOwner = connection?.owner || this.githubCodeOwner;
    this.githubCodeFilter = connection ? connection.repoFilter : this.githubCodeFilter;
    if (!this.indexPrefix && connection?.repoFilter) {
      const app = connection.repoFilter
        .split(',')[0]
        .trim()
        .match(/^([A-Za-z0-9]+)_/);
      if (app) this.indexPrefix = `${app[1]}_`;
    }
  }

  get githubCodeStatusLabel(): string {
    if (!this.githubCode) return 'Sin conectar';
    if (this.githubCode.status === 'expired' || this.githubCode.status === 'invalid') return 'Token rechazado';
    return 'Conectado';
  }

  get githubCodeStatusTone(): string {
    if (!this.githubCode) return 'neutral';
    if (this.githubCode.status === 'expired' || this.githubCode.status === 'invalid') return 'error';
    return 'success';
  }

  saveGithubCode(): void {
    this.githubCodeInfo = null;
    this.githubCodeError = null;
    const owner = this.githubCodeOwner.trim();
    if (!owner) {
      this.githubCodeError = 'Indica la organización de GitHub o la URL de un repositorio.';
      return;
    }
    if (!this.githubCode && !this.githubCodeToken.trim()) {
      this.githubCodeError = 'El token de GitHub es obligatorio.';
      return;
    }
    this.githubCodeBusy = true;
    this.codeReposService
      .saveGithubConnection({
        owner,
        repoFilter: this.githubCodeFilter.trim(),
        token: this.githubCodeToken.trim() || undefined,
        enabled: true,
      })
      .pipe(
        finalize(() => {
          this.githubCodeBusy = false;
        }),
      )
      .subscribe({
        next: (connection) => {
          this.applyGithubCode(connection);
          this.githubCodeToken = '';
          const sample = connection.sample?.length ? ` (p. ej. ${connection.sample.slice(0, 3).join(', ')})` : '';
          this.githubCodeInfo = `Conexión validada como ${connection.login || 'usuario de GitHub'}: ${connection.repositories ?? 0} repositorio(s) visibles${sample}.`;
          this.toastService.success('Conexión de GitHub guardada.');
        },
        error: (error) => {
          this.githubCodeError = error?.error?.message || 'No se pudo validar la conexión de GitHub.';
        },
      });
  }

  private get indexPrefixes(): string[] {
    return this.indexPrefix
      .split(',')
      .map((prefix) => prefix.trim())
      .filter(Boolean);
  }

  async checkCodeIndex(): Promise<void> {
    if (!this.indexPrefixes.length) {
      this.indexError = 'Indica el prefijo de los repos del aplicativo (p. ej. NU0139001_).';
      return;
    }
    this.indexBusy = true;
    this.indexError = null;
    this.indexProgress = 'Revisando el índice…';
    try {
      this.indexPlan = await firstValueFrom(this.codeReposService.getIndexPlan(this.indexPrefixes));
      this.indexProgress = null;
    } catch (error: any) {
      this.indexError = error?.error?.message || 'No se pudo revisar el índice.';
      this.indexProgress = null;
    } finally {
      this.indexBusy = false;
    }
  }

  /** Indexa (o actualiza) los repos pendientes, uno por llamada, mostrando el avance. */
  async buildCodeIndex(): Promise<void> {
    await this.checkCodeIndex();
    const pending = this.indexPlan?.pending || [];
    if (!pending.length || this.indexError) return;
    this.indexBusy = true;
    const failed: string[] = [];
    const started = Date.now();
    for (const [index, item] of pending.entries()) {
      this.indexProgress = `Indexando ${item.repo} (${index + 1} de ${pending.length})…`;
      try {
        await firstValueFrom(this.codeReposService.refreshIndexRepo(item.repo));
      } catch {
        failed.push(item.repo);
      }
    }
    this.indexBusy = false;
    await this.checkCodeIndex();
    this.indexProgress =
      `Listo en ${Math.round((Date.now() - started) / 1000)} s: ${pending.length - failed.length} repo(s) indexado(s)` +
      (failed.length ? `; con error: ${failed.join(', ')}` : '') +
      '.';
  }

  disconnectGithubCode(): void {
    this.githubCodeInfo = null;
    this.githubCodeError = null;
    this.githubCodeBusy = true;
    this.codeReposService
      .disconnectGithub()
      .pipe(
        finalize(() => {
          this.githubCodeBusy = false;
        }),
      )
      .subscribe({
        next: () => {
          this.githubCode = null;
          this.githubCodeToken = '';
          this.githubCodeInfo =
            'Conexión de GitHub eliminada: el generador no podrá leer el código de las HU hasta que la configures de nuevo.';
        },
        error: (error) => {
          this.githubCodeError = error?.error?.message || 'No se pudo desconectar GitHub.';
        },
      });
  }

  get hasTeamRows(): boolean {
    return this.teamRows.length > 0;
  }

  get hasCellRows(): boolean {
    return this.cellRows.length > 0;
  }

  saveConnection(): void {
    this.infoMessage = null;
    this.errorMessage = null;

    const organization = this.organization.trim();
    const pat = this.personalAccessToken.trim();

    if (!organization) {
      this.errorMessage = 'La organización es obligatoria.';
      return;
    }

    if (!pat) {
      this.errorMessage = 'Debes ingresar un PAT para guardar o reemplazar la conexión.';
      return;
    }

    this.savingConnection = true;
    this.azureService
      .saveConnection({ organization, personalAccessToken: pat })
      .pipe(finalize(() => (this.savingConnection = false)))
      .subscribe({
        next: (connection) => {
          this.applyConnection(connection);
          this.personalAccessToken = '';
          this.infoMessage = 'Conexión guardada y validada correctamente.';
          this.toastService.success('Conexión Azure DevOps guardada.');
        },
        error: (error: unknown) => {
          this.errorMessage = this.getErrorMessage(error);
          this.toastService.error(this.errorMessage);
        },
      });
  }

  validateConnection(): void {
    this.infoMessage = null;
    this.errorMessage = null;

    const organization = this.organization.trim() || this.connection?.organization || '';
    if (!organization) {
      this.errorMessage = 'Indica la organización para validar la conexión.';
      return;
    }

    this.validatingConnection = true;
    this.azureService
      .validateConnection(organization)
      .pipe(finalize(() => (this.validatingConnection = false)))
      .subscribe({
        next: (connection) => {
          this.applyConnection(connection);
          this.infoMessage = 'Conexión validada correctamente.';
          this.toastService.success('Conexión validada.');
        },
        error: (error: unknown) => {
          this.errorMessage = this.getErrorMessage(error);
          this.toastService.error(this.errorMessage);
        },
      });
  }

  disconnect(): void {
    this.infoMessage = null;
    this.errorMessage = null;

    const organization = this.connection?.organization || this.organization.trim();
    if (!organization) {
      this.errorMessage = 'No hay organización para desconectar.';
      return;
    }

    this.disconnectingConnection = true;
    this.azureService
      .disconnectConnection(organization)
      .pipe(finalize(() => (this.disconnectingConnection = false)))
      .subscribe({
        next: () => {
          this.connection = null;
          this.personalAccessToken = '';
          this.infoMessage = 'Conexión de Azure DevOps desconectada.';
          this.toastService.success('Conexión desconectada.');
          this.fetchConnection();
        },
        error: (error: unknown) => {
          this.errorMessage = this.getErrorMessage(error);
          this.toastService.error(this.errorMessage);
        },
      });
  }

  // ── GitHub Models (Copilot) — Device Flow OAuth ─────────────────────
  get isGithubBusy(): boolean {
    return (
      this.loadingGithub ||
      this.githubConnecting ||
      this.validatingGithub ||
      this.disconnectingGithub ||
      this.loadingGithubModels
    );
  }

  private fetchGithubConnection(): void {
    this.loadingGithub = true;
    this.githubModelsService
      .getConnection()
      .pipe(finalize(() => (this.loadingGithub = false)))
      .subscribe({
        next: (connection) => {
          this.applyGithubConnection(connection);
          // Lo que muestra la pantalla ("Activo como proveedor") es lo que usa el generador.
          this.syncGithubProviderState();
          if (connection?.status === 'connected') {
            this.loadGithubModels();
          }
        },
        error: (error: unknown) => {
          this.githubErrorMessage = this.getErrorMessage(error, 'No se pudo cargar la conexión de GitHub Models.');
        },
      });
  }

  /**
   * Inicia el GitHub OAuth Device Flow: pide un código a GitHub, abre la página
   * de autorización y hace polling hasta que el usuario autorice (como DBeaver).
   */
  connectWithGithub(): void {
    this.githubInfoMessage = null;
    this.githubErrorMessage = null;
    this.stopGithubPolling();

    this.githubConnecting = true;
    this.githubModelsService.deviceStart().subscribe({
      next: (device) => {
        this.githubDeviceCode = device.deviceCode;
        this.githubUserCode = device.userCode;
        this.githubVerificationUri = device.verificationUri;

        // Abrimos la página de autorización de GitHub en una pestaña nueva.
        try {
          window.open(device.verificationUri, '_blank', 'noopener,noreferrer');
        } catch {
          // Si el navegador bloquea el popup, el usuario puede usar el enlace mostrado.
        }

        this.githubInfoMessage = `Autoriza en GitHub con el código ${device.userCode}. Esperando confirmación...`;
        this.startGithubPolling(device.interval || 5, device.expiresIn || 900);
      },
      error: (error: unknown) => {
        this.githubConnecting = false;
        this.githubErrorMessage = this.getErrorMessage(error, 'No se pudo iniciar la conexión con GitHub.');
        this.toastService.error(this.githubErrorMessage);
      },
    });
  }

  private startGithubPolling(intervalSeconds: number, expiresInSeconds: number): void {
    const deadline = Date.now() + expiresInSeconds * 1000;
    let periodMs = Math.max(intervalSeconds, 1) * 1000;

    const scheduleNext = () => {
      this.githubPollSub = timer(periodMs).subscribe(() =>
        this.pollOnce(deadline, scheduleNext, (ms) => {
          periodMs = ms;
        }),
      );
    };
    scheduleNext();
  }

  private pollOnce(deadline: number, scheduleNext: () => void, setPeriod: (ms: number) => void): void {
    if (Date.now() > deadline) {
      this.stopGithubPolling();
      this.githubConnecting = false;
      this.githubErrorMessage = 'El código expiró. Vuelve a iniciar la conexión con GitHub.';
      return;
    }

    this.githubModelsService
      .devicePoll(this.githubDeviceCode, {
        enabled: this.githubEnabled,
        selectedModel: this.githubSelectedModel || undefined,
      })
      .subscribe({
        next: (result) => {
          if (result.pending) {
            // GitHub pide reducir el ritmo del polling.
            if (result.slowDown) {
              setPeriod(7000);
            }
            scheduleNext();
            return;
          }
          // Autorizado: token guardado y conexión establecida.
          this.stopGithubPolling();
          this.githubConnecting = false;
          this.githubUserCode = '';
          this.githubVerificationUri = '';
          this.applyGithubConnection(result.connection ?? null);
          this.githubInfoMessage = 'Conexión de GitHub Models establecida correctamente.';
          this.toastService.success('Conectado con GitHub Copilot.');
          this.syncGithubProviderState();
          this.loadGithubModels();
        },
        error: (error: unknown) => {
          this.stopGithubPolling();
          this.githubConnecting = false;
          this.githubErrorMessage = this.getErrorMessage(error, 'No se pudo completar la autorización con GitHub.');
          this.toastService.error(this.githubErrorMessage);
        },
      });
  }

  private stopGithubPolling(): void {
    this.githubPollSub?.unsubscribe();
    this.githubPollSub = null;
  }

  cancelGithubConnect(): void {
    this.stopGithubPolling();
    this.githubConnecting = false;
    this.githubUserCode = '';
    this.githubVerificationUri = '';
    this.githubInfoMessage = null;
  }

  validateGithubConnection(): void {
    this.githubInfoMessage = null;
    this.githubErrorMessage = null;

    this.validatingGithub = true;
    this.githubModelsService
      .validateConnection()
      .pipe(finalize(() => (this.validatingGithub = false)))
      .subscribe({
        next: (connection) => {
          this.applyGithubConnection(connection);
          this.githubInfoMessage = 'Conexión de GitHub Models validada correctamente.';
          this.toastService.success('Conexión validada.');
          this.loadGithubModels();
        },
        error: (error: unknown) => {
          this.githubErrorMessage = this.getErrorMessage(error, 'No se pudo validar la conexión de GitHub Models.');
          this.toastService.error(this.githubErrorMessage);
        },
      });
  }

  loadGithubModels(): void {
    this.loadingGithubModels = true;
    this.githubModelsService
      .listModels()
      .pipe(finalize(() => (this.loadingGithubModels = false)))
      .subscribe({
        next: (response) => {
          this.githubModels = response?.models ?? [];
          // Si el modelo seleccionado ya no existe en el catálogo, resetear.
          if (this.githubSelectedModel && !this.githubModels.some((m) => m.id === this.githubSelectedModel)) {
            this.githubSelectedModel = this.githubModels[0]?.id ?? '';
          }
        },
        error: (error: unknown) => {
          this.githubErrorMessage = this.getErrorMessage(error, 'No se pudo obtener el catálogo de modelos de GitHub.');
        },
      });
  }

  onGithubEnabledChange(): void {
    this.saveGithubPreferences();
  }

  onGithubModelChange(): void {
    this.saveGithubPreferences();
  }

  private saveGithubPreferences(): void {
    // Solo persistimos preferencias si ya hay conexión guardada.
    if (!this.githubConnection) {
      this.syncGithubProviderState();
      return;
    }

    this.loadingGithub = true;
    this.githubModelsService
      .updatePreferences({
        enabled: this.githubEnabled,
        selectedModel: this.githubSelectedModel || undefined,
      })
      .pipe(finalize(() => (this.loadingGithub = false)))
      .subscribe({
        next: (connection) => {
          this.applyGithubConnection(connection);
          this.syncGithubProviderState();
          this.toastService.success('Preferencias de GitHub Models actualizadas.');
        },
        error: (error: unknown) => {
          this.githubErrorMessage = this.getErrorMessage(error, 'No se pudieron actualizar las preferencias.');
          this.toastService.error(this.githubErrorMessage);
        },
      });
  }

  /**
   * Activa GitHub Models como proveedor de IA si el usuario lo habilitó y la
   * conexión está OK; de lo contrario, vuelve a DeepSeek (fallback por defecto).
   */
  private syncGithubProviderState(): void {
    const canUseGithub = this.githubEnabled && this.githubConnection?.status === 'connected';
    if (canUseGithub) {
      this.aiProvidersService.setActiveProvider('github-models');
    } else if (this.aiProvidersService.getActiveProviderId() === 'github-models') {
      // Si estaba activo GitHub y se deshabilita, volvemos a DeepSeek.
      this.aiProvidersService.setActiveProvider('deepseek');
    }
  }

  disconnectGithub(): void {
    this.githubInfoMessage = null;
    this.githubErrorMessage = null;
    this.stopGithubPolling();

    this.disconnectingGithub = true;
    this.githubModelsService
      .disconnectConnection()
      .pipe(finalize(() => (this.disconnectingGithub = false)))
      .subscribe({
        next: () => {
          this.githubConnection = null;
          this.githubEnabled = false;
          this.githubSelectedModel = '';
          this.githubModels = [];
          this.githubConnecting = false;
          this.githubUserCode = '';
          this.githubVerificationUri = '';
          this.githubInfoMessage = 'Conexión de GitHub Models desconectada.';
          this.toastService.success('Conexión desconectada.');
          // Al desconectar, aseguramos DeepSeek como proveedor activo.
          if (this.aiProvidersService.getActiveProviderId() === 'github-models') {
            this.aiProvidersService.setActiveProvider('deepseek');
          }
          this.fetchGithubConnection();
        },
        error: (error: unknown) => {
          this.githubErrorMessage = this.getErrorMessage(error, 'No se pudo desconectar GitHub Models.');
          this.toastService.error(this.githubErrorMessage);
        },
      });
  }

  private applyGithubConnection(connection: GitHubModelsConnectionResponse | GitHubModelsConnectionView | null): void {
    if (!connection) {
      this.githubConnection = null;
      return;
    }
    this.githubConnection = {
      ...connection,
      updatedAt: (connection as GitHubModelsConnectionView).updatedAt ?? connection.lastValidatedAt,
    };
    this.githubEnabled = !!connection.enabled;
    this.githubSelectedModel = connection.selectedModel ?? this.githubSelectedModel;
  }

  get githubStatusLabel(): string {
    if (!this.githubConnection) {
      return 'No configurado';
    }
    switch (this.githubConnection.status) {
      case 'connected':
        // Si el toggle está desactivado, la conexión está conectada pero no se usa como proveedor.
        return this.githubEnabled ? 'Conectado' : 'Inactivo';
      case 'disconnected':
        return 'Pendiente';
      case 'invalid':
      case 'expired':
        return 'Error';
      default:
        return 'No configurado';
    }
  }

  get githubStatusTone(): 'success' | 'warning' | 'danger' | 'neutral' {
    if (!this.githubConnection) {
      return 'neutral';
    }
    switch (this.githubConnection.status) {
      case 'connected':
        // Conectado pero inactivo (toggle apagado) => tono neutro/aviso, no verde.
        return this.githubEnabled ? 'success' : 'warning';
      case 'disconnected':
        return 'warning';
      case 'invalid':
      case 'expired':
        return 'danger';
      default:
        return 'neutral';
    }
  }

  requestDisconnect(target: 'azure' | 'github'): void {
    this.disconnectTarget = target;
    if (target === 'azure') {
      this.disconnectConfirmTitle = 'Desconectar Azure DevOps';
      this.disconnectConfirmMessage = '¿Deseas desconectar la integración de Azure DevOps?';
    } else {
      this.disconnectConfirmTitle = 'Desconectar GitHub Models';
      this.disconnectConfirmMessage =
        '¿Deseas desconectar la integración de GitHub Models? Se volverá a DeepSeek como proveedor por defecto.';
    }
    this.isDisconnectConfirmOpen = true;
  }

  confirmDisconnect(): void {
    const target = this.disconnectTarget;
    this.closeDisconnectConfirm();

    if (target === 'azure') {
      this.disconnect();
    } else if (target === 'github') {
      this.disconnectGithub();
    }
  }

  closeDisconnectConfirm(): void {
    this.isDisconnectConfirmOpen = false;
    this.disconnectTarget = null;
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

  private loadGeneralSectionsConfig(): void {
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
  private loadCellsConfig(): void {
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

  private fetchConnection(): void {
    this.loadingConnection = true;
    this.azureService
      .getConnection(this.organization)
      .pipe(finalize(() => (this.loadingConnection = false)))
      .subscribe({
        next: (connection) => {
          this.connection = connection;
          if (connection?.organization) {
            this.organization = connection.organization;
          }
        },
        error: (error: unknown) => {
          this.errorMessage = this.getErrorMessage(error);
        },
      });
  }

  private applyConnection(connection: AzureDevOpsConnectionResponse): void {
    this.connection = {
      ...connection,
      updatedAt: connection.lastValidatedAt,
    };
    this.organization = connection.organization;
  }

  private getErrorMessage(error: unknown, fallback = 'No se pudo completar la operación con Azure DevOps.'): string {
    if (typeof error === 'string' && error.trim()) {
      return error;
    }

    if (error && typeof error === 'object') {
      const anyError = error as Record<string, any>;
      const nested = anyError['error'];
      const candidate = nested?.['message'] || anyError['message'] || anyError['userMessage'];
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate;
      }
    }

    return fallback;
  }

  get azureStatusLabel(): string {
    if (!this.connection) {
      return 'No configurado';
    }

    switch (this.connection.status) {
      case 'connected':
        return 'Conectado';
      case 'disconnected':
        return 'Pendiente';
      case 'expired':
        return 'PAT vencido';
      case 'invalid':
        return 'PAT inválido';
      default:
        return 'No configurado';
    }
  }

  get azureStatusTone(): 'success' | 'warning' | 'danger' | 'neutral' {
    if (!this.connection) {
      return 'neutral';
    }

    switch (this.connection.status) {
      case 'connected':
        return 'success';
      case 'disconnected':
        return 'warning';
      case 'invalid':
      case 'expired':
        return 'danger';
      default:
        return 'neutral';
    }
  }
}
