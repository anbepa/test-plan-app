import { computed, inject, Injectable, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { GithubCodeConnection } from '@domain/models/code-agent.model';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { describeError } from '@shared/utils/error-message';
import { finalize } from 'rxjs/operators';

/** GitHub como origen del código de la HU. */
@Injectable()
export class GithubCodeStore {
  private readonly toastService = inject(ToastService);
  private readonly codeReposService = inject(AzureReposService);

  // ── GitHub como origen del código de la HU ──
  readonly githubCode = signal<GithubCodeConnection | null>(null);
  readonly githubCodeOwner = signal('');
  readonly githubCodeFilter = signal('');
  readonly githubCodeToken = signal('');
  readonly showGithubCodeToken = signal(false);
  readonly githubCodeBusy = signal(false);
  readonly githubCodeInfo = signal<string | null>(null);
  readonly githubCodeError = signal<string | null>(null);

  fetchGithubCode(): void {
    this.codeReposService.getGithubConnection().subscribe({
      next: (connection) => this.applyGithubCode(connection),
      error: () => {
        this.githubCode.set(null);
      },
    });
  }

  private applyGithubCode(connection: GithubCodeConnection | null): void {
    this.githubCode.set(connection);
    this.githubCodeOwner.set(connection?.owner || this.githubCodeOwner());
    this.githubCodeFilter.set(connection ? connection.repoFilter : this.githubCodeFilter());
  }

  readonly githubCodeStatusLabel = computed(() => {
    const githubCode = this.githubCode();
    if (!githubCode) return 'Sin conectar';
    if (githubCode.status === 'expired' || githubCode.status === 'invalid') return 'Token rechazado';
    return 'Conectado';
  });

  readonly githubCodeStatusTone = computed(() => {
    const githubCode = this.githubCode();
    if (!githubCode) return 'neutral';
    if (githubCode.status === 'expired' || githubCode.status === 'invalid') return 'error';
    return 'success';
  });

  saveGithubCode(): void {
    this.githubCodeInfo.set(null);
    this.githubCodeError.set(null);
    const owner = this.githubCodeOwner().trim();
    if (!owner) {
      this.githubCodeError.set('Indica la organización de GitHub o la URL de un repositorio.');
      return;
    }
    if (!this.githubCode() && !this.githubCodeToken().trim()) {
      this.githubCodeError.set('El token de GitHub es obligatorio.');
      return;
    }
    this.githubCodeBusy.set(true);
    this.codeReposService
      .saveGithubConnection({
        owner,
        repoFilter: this.githubCodeFilter().trim(),
        token: this.githubCodeToken().trim() || undefined,
        enabled: true,
      })
      .pipe(
        finalize(() => {
          this.githubCodeBusy.set(false);
        }),
      )
      .subscribe({
        next: (connection) => {
          this.applyGithubCode(connection);
          this.githubCodeToken.set('');
          const sample = connection.sample?.length ? ` (p. ej. ${connection.sample.slice(0, 3).join(', ')})` : '';
          this.githubCodeInfo.set(
            `Conexión validada como ${connection.login || 'usuario de GitHub'}: ${connection.repositories ?? 0} repositorio(s) visibles${sample}.`,
          );
          this.toastService.success('Conexión de GitHub guardada.');
        },
        error: (error) => {
          this.githubCodeError.set(describeError(error, 'No se pudo validar la conexión de GitHub.'));
        },
      });
  }

  disconnectGithubCode(): void {
    this.githubCodeInfo.set(null);
    this.githubCodeError.set(null);
    this.githubCodeBusy.set(true);
    this.codeReposService
      .disconnectGithub()
      .pipe(
        finalize(() => {
          this.githubCodeBusy.set(false);
        }),
      )
      .subscribe({
        next: () => {
          this.githubCode.set(null);
          this.githubCodeToken.set('');
          this.githubCodeInfo.set(
            'Conexión de GitHub eliminada: el generador no podrá leer el código de las HU hasta que la configures de nuevo.',
          );
        },
        error: (error) => {
          this.githubCodeError.set(describeError(error, 'No se pudo desconectar GitHub.'));
        },
      });
  }
}
