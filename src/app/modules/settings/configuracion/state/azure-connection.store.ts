import { computed, inject, Injectable, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { AzureDevOpsConnectionResponse, AzureDevOpsConnectionView } from '@domain/models/azure-devops.model';
import { AzureDevOpsIntegrationService } from '@infrastructure/driven-adapters/integrations/azure-devops-integration.service';
import { describeError } from '@shared/utils/error-message';
import { finalize } from 'rxjs/operators';

const OPERATION_FAILED = 'No se pudo completar la operación con Azure DevOps.';

/** Conexión con Azure DevOps: guardar, validar, desconectar y estado que se muestra. */
@Injectable()
export class AzureConnectionStore {
  private readonly azureService = inject(AzureDevOpsIntegrationService);
  private readonly toastService = inject(ToastService);

  readonly organization = signal('GrupoBancolombia');
  readonly personalAccessToken = signal('');

  readonly connection = signal<AzureDevOpsConnectionView | null>(null);

  readonly loadingConnection = signal(false);
  readonly savingConnection = signal(false);
  readonly validatingConnection = signal(false);
  readonly disconnectingConnection = signal(false);

  readonly infoMessage = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);

  // ── Estado exclusivo de UI (no afecta la lógica de negocio) ──
  readonly showPat = signal(false);

  readonly isBusy = computed(
    () =>
      this.loadingConnection() ||
      this.savingConnection() ||
      this.validatingConnection() ||
      this.disconnectingConnection(),
  );

  // ── Helpers de presentación ─────────────────────────────────────────
  /** Alterna la visibilidad del PAT en el input (solo UI). */
  togglePatVisibility(): void {
    this.showPat.set(!this.showPat());
  }

  saveConnection(): void {
    this.infoMessage.set(null);
    this.errorMessage.set(null);

    const organization = this.organization().trim();
    const pat = this.personalAccessToken().trim();

    if (!organization) {
      this.errorMessage.set('La organización es obligatoria.');
      return;
    }

    if (!pat) {
      this.errorMessage.set('Debes ingresar un PAT para guardar o reemplazar la conexión.');
      return;
    }

    this.savingConnection.set(true);
    this.azureService
      .saveConnection({ organization, personalAccessToken: pat })
      .pipe(finalize(() => this.savingConnection.set(false)))
      .subscribe({
        next: (connection) => {
          this.applyConnection(connection);
          this.personalAccessToken.set('');
          this.infoMessage.set('Conexión guardada y validada correctamente.');
          this.toastService.success('Conexión Azure DevOps guardada.');
        },
        error: (error: unknown) => {
          this.errorMessage.set(describeError(error, OPERATION_FAILED));
          this.toastService.error(this.errorMessage()!);
        },
      });
  }

  disconnect(): void {
    this.infoMessage.set(null);
    this.errorMessage.set(null);

    const organization = this.connection()?.organization || this.organization().trim();
    if (!organization) {
      this.errorMessage.set('No hay organización para desconectar.');
      return;
    }

    this.disconnectingConnection.set(true);
    this.azureService
      .disconnectConnection(organization)
      .pipe(finalize(() => this.disconnectingConnection.set(false)))
      .subscribe({
        next: () => {
          this.connection.set(null);
          this.personalAccessToken.set('');
          this.infoMessage.set('Conexión de Azure DevOps desconectada.');
          this.toastService.success('Conexión desconectada.');
          this.fetchConnection();
        },
        error: (error: unknown) => {
          this.errorMessage.set(describeError(error, OPERATION_FAILED));
          this.toastService.error(this.errorMessage()!);
        },
      });
  }

  fetchConnection(): void {
    this.loadingConnection.set(true);
    this.azureService
      .getConnection(this.organization())
      .pipe(finalize(() => this.loadingConnection.set(false)))
      .subscribe({
        next: (connection) => {
          this.connection.set(connection);
          if (connection?.organization) {
            this.organization.set(connection.organization);
          }
        },
        error: (error: unknown) => {
          this.errorMessage.set(describeError(error, OPERATION_FAILED));
        },
      });
  }

  private applyConnection(connection: AzureDevOpsConnectionResponse): void {
    this.connection.set({
      ...connection,
      updatedAt: connection.lastValidatedAt,
    });
    this.organization.set(connection.organization);
  }

  readonly azureStatusLabel = computed(() => {
    const connection = this.connection();
    if (!connection) {
      return 'No configurado';
    }

    switch (connection.status) {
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
  });

  readonly azureStatusTone = computed<'success' | 'warning' | 'danger' | 'neutral'>(() => {
    const connection = this.connection();
    if (!connection) {
      return 'neutral';
    }

    switch (connection.status) {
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
  });
}
