import { inject } from '@angular/core';
import { finalize } from 'rxjs/operators';
import { Subscription, timer } from 'rxjs';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import {
  GitHubModelsConnectionResponse,
  GitHubModelsConnectionView,
  GitHubModel,
  effortLabel,
} from '@domain/models/github-models.model';
import { AiProvidersService } from '@core/ai/ai-providers.service';

import { GithubCodeState } from './github-code.state';

/** La opción «Automático» del catálogo de Copilot. */
const AUTO_MODEL = 'auto';

/** GitHub Models (Copilot): autorización por código, catálogo de modelos y proveedor de IA activo. */
export abstract class GithubModelsState extends GithubCodeState {
  private githubModelsService = inject(GitHubModelsIntegrationService);
  private aiProvidersService = inject(AiProvidersService);

  // ── Estado GitHub Models (Copilot) ──────────────────────────────────
  githubEnabled = false;
  githubSelectedModel = '';
  githubModels: GitHubModel[] = [];
  /** Nivel de esfuerzo guardado para cada modelo. */
  private githubEfforts: Record<string, string> = {};
  githubConnection: GitHubModelsConnectionView | null = null;

  loadingGithub = false;
  validatingGithub = false;
  disconnectingGithub = false;
  loadingGithubModels = false;

  // ── Estado del Device Flow OAuth ──
  githubConnecting = false;
  // true mientras dura el flujo de autorización
  githubUserCode = '';
  // código que el usuario debe pegar en GitHub
  githubVerificationUri = '';
  // URL de GitHub para autorizar
  private githubPollSub: Subscription | null = null;
  private githubDeviceCode = '';

  githubInfoMessage: string | null = null;
  githubErrorMessage: string | null = null;
  deviceCodeCopied = false;
  githubMenuOpen = false;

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

  /** Modelos propios de la cuenta: «Automático» no es uno más, elige entre ellos. */
  get githubModelCount(): number {
    return this.githubModels.filter((model) => model.id !== AUTO_MODEL).length;
  }

  private get githubModel(): GitHubModel | undefined {
    return this.githubModels.find((model) => model.id === this.githubSelectedModel);
  }

  /** «Automático» no deja elegir el esfuerzo: Copilot decide el modelo en cada pregunta. */
  get githubIsAutomatic(): boolean {
    return this.githubSelectedModel === AUTO_MODEL;
  }

  /** Niveles que admite el modelo elegido, con el predeterminado marcado. Vacío si no deja elegirlo. */
  get githubEffortOptions(): { level: string; label: string }[] {
    const model = this.githubModel;
    return (model?.efforts ?? []).map((level) => ({
      level,
      label: effortLabel(level) + (level === model?.defaultEffort ? ' (predeterminado)' : ''),
    }));
  }

  /** El nivel con el que trabaja el modelo elegido: el guardado o su predeterminado. */
  get githubEffort(): string {
    const model = this.githubModel;
    const saved = this.githubEfforts[this.githubSelectedModel];
    return saved && model?.efforts?.includes(saved) ? saved : (model?.defaultEffort ?? '');
  }

  protected fetchGithubConnection(): void {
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

  protected stopGithubPolling(): void {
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
          this.githubEfforts = response?.efforts ?? {};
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

  onGithubEffortChange(level: string): void {
    const previous = this.githubEfforts;
    this.githubEfforts = { ...previous, [this.githubSelectedModel]: level };
    this.saveGithubPreferences(level, () => (this.githubEfforts = previous));
  }

  private saveGithubPreferences(effort?: string, undo?: () => void): void {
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
        ...(effort ? { effort } : {}),
      })
      .pipe(finalize(() => (this.loadingGithub = false)))
      .subscribe({
        next: (connection) => {
          this.applyGithubConnection(connection);
          this.syncGithubProviderState();
          this.toastService.success('Preferencias de GitHub Models actualizadas.');
        },
        error: (error: unknown) => {
          undo?.();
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
}
