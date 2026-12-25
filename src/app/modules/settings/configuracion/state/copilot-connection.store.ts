import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { AiProvidersService } from '@core/ai/ai-providers.service';
import { CopilotModelService } from '@core/ai/copilot-model.service';
import { ToastService } from '@core/services/toast.service';
import { GitHubModelsConnectionResponse, GitHubModelsConnectionView } from '@domain/models/github-models.model';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import { describeError } from '@shared/utils/error-message';
import { Subscription, timer } from 'rxjs';
import { finalize } from 'rxjs/operators';

/** GitHub Models (Copilot): conexión por código y proveedor de IA activo. El modelo se elige en el chat. */
@Injectable()
export class CopilotConnectionStore {
  private readonly toastService = inject(ToastService);
  private readonly githubModelsService = inject(GitHubModelsIntegrationService);
  private readonly aiProvidersService = inject(AiProvidersService);
  private readonly copilotModel = inject(CopilotModelService);

  // ── Estado GitHub Models (Copilot) ──────────────────────────────────
  readonly githubEnabled = signal(false);
  readonly githubConnection = signal<GitHubModelsConnectionView | null>(null);

  readonly loadingGithub = signal(false);
  readonly validatingGithub = signal(false);
  readonly disconnectingGithub = signal(false);

  // ── Estado del Device Flow OAuth ──
  /** true mientras dura el flujo de autorización */
  readonly githubConnecting = signal(false);
  /** código que el usuario debe pegar en GitHub */
  readonly githubUserCode = signal('');
  /** URL de GitHub para autorizar */
  readonly githubVerificationUri = signal('');
  private githubPollSub: Subscription | null = null;
  private githubDeviceCode = '';

  readonly githubInfoMessage = signal<string | null>(null);
  readonly githubErrorMessage = signal<string | null>(null);
  readonly deviceCodeCopied = signal(false);
  readonly githubMenuOpen = signal(false);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopGithubPolling());
  }

  /** Copia el código del Device Flow al portapapeles y muestra confirmación. */
  copyDeviceCode(): void {
    if (!this.githubUserCode()) {
      return;
    }
    navigator.clipboard
      ?.writeText(this.githubUserCode())
      .then(() => {
        this.deviceCodeCopied.set(true);
        setTimeout(() => this.deviceCodeCopied.set(false), 2000);
      })
      .catch(() => this.toastService.error('No se pudo copiar el código.'));
  }

  /** Abre/cierra el menú secundario (•••) de GitHub Models (solo UI). */
  toggleGithubMenu(): void {
    this.githubMenuOpen.set(!this.githubMenuOpen());
  }

  /** Cierra el menú secundario (•••) de GitHub Models (solo UI). */
  closeGithubMenu(): void {
    this.githubMenuOpen.set(false);
  }

  // ── GitHub Models (Copilot) — Device Flow OAuth ─────────────────────
  readonly isGithubBusy = computed(
    () => this.loadingGithub() || this.githubConnecting() || this.validatingGithub() || this.disconnectingGithub(),
  );

  fetchGithubConnection(): void {
    this.loadingGithub.set(true);
    this.githubModelsService
      .getConnection()
      .pipe(finalize(() => this.loadingGithub.set(false)))
      .subscribe({
        next: (connection) => {
          this.applyGithubConnection(connection);
          // Lo que muestra la pantalla ("Activo como proveedor") es lo que usa el generador.
          this.syncGithubProviderState();
        },
        error: (error: unknown) => {
          this.githubErrorMessage.set(describeError(error, 'No se pudo cargar la conexión de GitHub Models.'));
        },
      });
  }

  /**
   * Inicia el GitHub OAuth Device Flow: pide un código a GitHub, abre la página
   * de autorización y hace polling hasta que el usuario autorice (como DBeaver).
   */
  connectWithGithub(): void {
    this.githubInfoMessage.set(null);
    this.githubErrorMessage.set(null);
    this.stopGithubPolling();

    this.githubConnecting.set(true);
    this.githubModelsService.deviceStart().subscribe({
      next: (device) => {
        this.githubDeviceCode = device.deviceCode;
        this.githubUserCode.set(device.userCode);
        this.githubVerificationUri.set(device.verificationUri);

        // Abrimos la página de autorización de GitHub en una pestaña nueva.
        try {
          window.open(device.verificationUri, '_blank', 'noopener,noreferrer');
        } catch {
          // Si el navegador bloquea el popup, el usuario puede usar el enlace mostrado.
        }

        this.githubInfoMessage.set(`Autoriza en GitHub con el código ${device.userCode}. Esperando confirmación...`);
        this.startGithubPolling(device.interval || 5, device.expiresIn || 900);
      },
      error: (error: unknown) => {
        this.githubConnecting.set(false);
        this.githubErrorMessage.set(describeError(error, 'No se pudo iniciar la conexión con GitHub.'));
        this.toastService.error(this.githubErrorMessage()!);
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
      this.githubConnecting.set(false);
      this.githubErrorMessage.set('El código expiró. Vuelve a iniciar la conexión con GitHub.');
      return;
    }

    this.githubModelsService
      // Quien conecta por primera vez quiere usarla; al reconectar se respeta el interruptor.
      .devicePoll(this.githubDeviceCode, { enabled: this.githubConnection() ? this.githubEnabled() : true })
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
          this.githubConnecting.set(false);
          this.githubUserCode.set('');
          this.githubVerificationUri.set('');
          this.applyGithubConnection(result.connection ?? null);
          this.githubInfoMessage.set('Conexión de GitHub Models establecida correctamente.');
          this.toastService.success('Conectado con GitHub Copilot.');
          this.syncGithubProviderState();
          // Deja elegido un modelo si la cuenta aún no tiene: así ya se puede generar un plan.
          void this.copilotModel.load();
        },
        error: (error: unknown) => {
          this.stopGithubPolling();
          this.githubConnecting.set(false);
          this.githubErrorMessage.set(describeError(error, 'No se pudo completar la autorización con GitHub.'));
          this.toastService.error(this.githubErrorMessage()!);
        },
      });
  }

  private stopGithubPolling(): void {
    this.githubPollSub?.unsubscribe();
    this.githubPollSub = null;
  }

  cancelGithubConnect(): void {
    this.stopGithubPolling();
    this.githubConnecting.set(false);
    this.githubUserCode.set('');
    this.githubVerificationUri.set('');
    this.githubInfoMessage.set(null);
  }

  validateGithubConnection(): void {
    this.githubInfoMessage.set(null);
    this.githubErrorMessage.set(null);

    this.validatingGithub.set(true);
    this.githubModelsService
      .validateConnection()
      .pipe(finalize(() => this.validatingGithub.set(false)))
      .subscribe({
        next: (connection) => {
          this.applyGithubConnection(connection);
          this.githubInfoMessage.set('Conexión de GitHub Models validada correctamente.');
          this.toastService.success('Conexión validada.');
        },
        error: (error: unknown) => {
          this.githubErrorMessage.set(describeError(error, 'No se pudo validar la conexión de GitHub Models.'));
          this.toastService.error(this.githubErrorMessage()!);
        },
      });
  }

  onGithubEnabledChange(): void {
    // Solo persistimos preferencias si ya hay conexión guardada.
    if (!this.githubConnection()) {
      this.syncGithubProviderState();
      return;
    }

    this.loadingGithub.set(true);
    this.githubModelsService
      .updatePreferences({ enabled: this.githubEnabled() })
      .pipe(finalize(() => this.loadingGithub.set(false)))
      .subscribe({
        next: (connection) => {
          this.applyGithubConnection(connection);
          this.syncGithubProviderState();
          this.toastService.success('Preferencias de GitHub Models actualizadas.');
        },
        error: (error: unknown) => {
          this.githubErrorMessage.set(describeError(error, 'No se pudieron actualizar las preferencias.'));
          this.toastService.error(this.githubErrorMessage()!);
        },
      });
  }

  /**
   * Activa GitHub Models como proveedor de IA si el usuario lo habilitó y la
   * conexión está OK; de lo contrario, vuelve a DeepSeek (fallback por defecto).
   */
  private syncGithubProviderState(): void {
    const canUseGithub = this.githubEnabled() && this.githubConnection()?.status === 'connected';
    if (canUseGithub) {
      this.aiProvidersService.setActiveProvider('github-models');
    } else if (this.aiProvidersService.getActiveProviderId() === 'github-models') {
      // Si estaba activo GitHub y se deshabilita, volvemos a DeepSeek.
      this.aiProvidersService.setActiveProvider('deepseek');
    }
  }

  disconnectGithub(): void {
    this.githubInfoMessage.set(null);
    this.githubErrorMessage.set(null);
    this.stopGithubPolling();

    this.disconnectingGithub.set(true);
    this.githubModelsService
      .disconnectConnection()
      .pipe(finalize(() => this.disconnectingGithub.set(false)))
      .subscribe({
        next: () => {
          this.githubConnection.set(null);
          this.githubEnabled.set(false);
          this.copilotModel.clear();
          this.githubConnecting.set(false);
          this.githubUserCode.set('');
          this.githubVerificationUri.set('');
          this.githubInfoMessage.set('Conexión de GitHub Models desconectada.');
          this.toastService.success('Conexión desconectada.');
          // Al desconectar, aseguramos DeepSeek como proveedor activo.
          if (this.aiProvidersService.getActiveProviderId() === 'github-models') {
            this.aiProvidersService.setActiveProvider('deepseek');
          }
          this.fetchGithubConnection();
        },
        error: (error: unknown) => {
          this.githubErrorMessage.set(describeError(error, 'No se pudo desconectar GitHub Models.'));
          this.toastService.error(this.githubErrorMessage()!);
        },
      });
  }

  private applyGithubConnection(connection: GitHubModelsConnectionResponse | GitHubModelsConnectionView | null): void {
    if (!connection) {
      this.githubConnection.set(null);
      return;
    }
    this.githubConnection.set({
      ...connection,
      updatedAt: (connection as GitHubModelsConnectionView).updatedAt ?? connection.lastValidatedAt,
    });
    this.githubEnabled.set(!!connection.enabled);
  }

  readonly githubStatusLabel = computed(() => {
    const githubConnection = this.githubConnection();
    if (!githubConnection) {
      return 'No configurado';
    }
    switch (githubConnection.status) {
      case 'connected':
        // Si el toggle está desactivado, la conexión está conectada pero no se usa como proveedor.
        return this.githubEnabled() ? 'Conectado' : 'Inactivo';
      case 'disconnected':
        return 'Pendiente';
      case 'invalid':
      case 'expired':
        return 'Error';
      default:
        return 'No configurado';
    }
  });

  readonly githubStatusTone = computed<'success' | 'warning' | 'danger' | 'neutral'>(() => {
    const githubConnection = this.githubConnection();
    if (!githubConnection) {
      return 'neutral';
    }
    switch (githubConnection.status) {
      case 'connected':
        // Conectado pero inactivo (toggle apagado) => tono neutro/aviso, no verde.
        return this.githubEnabled() ? 'success' : 'warning';
      case 'disconnected':
        return 'warning';
      case 'invalid':
      case 'expired':
        return 'danger';
      default:
        return 'neutral';
    }
  });
}
