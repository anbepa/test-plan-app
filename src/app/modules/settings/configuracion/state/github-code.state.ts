import { inject } from '@angular/core';
import { finalize } from 'rxjs/operators';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { CodeIndexPlan, GithubCodeConnection } from '@domain/models/code-agent.model';
import { firstValueFrom } from 'rxjs';

import { AzureConnectionState } from './azure-connection.state';
import { describeError } from '@shared/utils/error-message';

/** GitHub como origen del código de la HU e índice de código del aplicativo. */
export abstract class GithubCodeState extends AzureConnectionState {
  private codeReposService = inject(AzureReposService);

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
          this.githubCodeError = describeError(error, 'No se pudo validar la conexión de GitHub.');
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
      this.indexError = describeError(error, 'No se pudo revisar el índice.');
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
          this.githubCodeError = describeError(error, 'No se pudo desconectar GitHub.');
        },
      });
  }
}
