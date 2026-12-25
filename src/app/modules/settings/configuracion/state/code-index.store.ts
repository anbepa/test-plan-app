import { computed, inject, Injectable, linkedSignal, signal } from '@angular/core';
import { CodeIndexPlan, GithubCodeConnection } from '@domain/models/code-agent.model';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { describeError } from '@shared/utils/error-message';
import { firstValueFrom } from 'rxjs';
import { GithubCodeStore } from './github-code.store';

/** "APP01_servicio, …" → "APP01_": código del aplicativo del primer filtro. */
function appPrefix(repoFilter = ''): string {
  const app = repoFilter
    .split(',')[0]
    .trim()
    .match(/^([A-Za-z0-9]+)_/);
  return app ? `${app[1]}_` : '';
}

/** Índice de código del aplicativo: búsqueda sin el límite de GitHub. */
@Injectable()
export class CodeIndexStore {
  private readonly code = inject(GithubCodeStore);
  private readonly indexReposService = inject(AzureReposService);

  /** Prefijo escrito por el usuario; si está vacío se deduce de la conexión de GitHub. */
  readonly indexPrefix = linkedSignal<GithubCodeConnection | null, string>({
    source: this.code.githubCode,
    computation: (connection, previous) => previous?.value || appPrefix(connection?.repoFilter),
  });
  readonly indexPlan = signal<CodeIndexPlan | null>(null);
  readonly indexBusy = signal(false);
  readonly indexProgress = signal<string | null>(null);
  readonly indexError = signal<string | null>(null);

  private readonly indexPrefixes = computed<string[]>(() =>
    this.indexPrefix()
      .split(',')
      .map((prefix) => prefix.trim())
      .filter(Boolean),
  );

  async checkCodeIndex(): Promise<void> {
    if (!this.indexPrefixes().length) {
      this.indexError.set('Indica el prefijo de los repos del aplicativo (p. ej. NU0139001_).');
      return;
    }
    this.indexBusy.set(true);
    this.indexError.set(null);
    this.indexProgress.set('Revisando el índice…');
    try {
      this.indexPlan.set(await firstValueFrom(this.indexReposService.getIndexPlan(this.indexPrefixes())));
      this.indexProgress.set(null);
    } catch (error) {
      this.indexError.set(describeError(error, 'No se pudo revisar el índice.'));
      this.indexProgress.set(null);
    } finally {
      this.indexBusy.set(false);
    }
  }

  /** Indexa (o actualiza) los repos pendientes, uno por llamada, mostrando el avance. */
  async buildCodeIndex(): Promise<void> {
    await this.checkCodeIndex();
    const pending = this.indexPlan()?.pending || [];
    if (!pending.length || this.indexError()) return;
    this.indexBusy.set(true);
    const failed: string[] = [];
    const started = Date.now();
    for (const [index, item] of pending.entries()) {
      this.indexProgress.set(`Indexando ${item.repo} (${index + 1} de ${pending.length})…`);
      try {
        await firstValueFrom(this.indexReposService.refreshIndexRepo(item.repo));
      } catch {
        failed.push(item.repo);
      }
    }
    this.indexBusy.set(false);
    await this.checkCodeIndex();
    this.indexProgress.set(
      `Listo en ${Math.round((Date.now() - started) / 1000)} s: ${pending.length - failed.length} repo(s) indexado(s)` +
        (failed.length ? `; con error: ${failed.join(', ')}` : '') +
        '.',
    );
  }
}
