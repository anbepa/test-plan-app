import { Injectable, computed, inject, signal } from '@angular/core';
import { WorkItemChangeGroup, WorkItemChanges, changeGroupKey } from '@domain/models/code-agent.model';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { asApiError, describeError } from '@shared/utils/error-message';
import { Subscription, firstValueFrom } from 'rxjs';
import { finalize } from 'rxjs/operators';
import { BranchPickerStore, CODE_ERROR } from './branch-picker.store';
import { HuFormStore } from './hu-form.store';
import { TechContextStore } from './tech-context.store';

/** Tiempo en que lo consultado se da por vigente para el agente: después puede haber commits nuevos. */
const FRESH_MS = 3 * 60_000;

/** PRs, commits y ramas de la HU en GitHub: si existen, el agente analiza exactamente esos cambios. */
@Injectable()
export class HuChangesStore {
  private readonly repos = inject(AzureReposService);
  private readonly form = inject(HuFormStore);
  private readonly picker = inject(BranchPickerStore);
  private readonly context = inject(TechContextStore);

  private readonly found = signal<WorkItemChanges | null>(null);
  readonly isLoading = signal(false);
  /** Aviso cuando se sugirió una rama que tiene el ID de la HU. */
  readonly branchHint = signal<string | null>(null);
  /** El usuario prefiere elegir otra rama aunque la HU tenga cambios. */
  readonly isIgnored = signal(false);
  /** Grupos que el usuario desmarcó (`changeGroupKey`). */
  readonly excluded = signal<string[]>([]);
  private search?: Subscription;
  private foundAt = 0;

  /** Cambios de la HU del formulario: los de otra no cuentan. */
  readonly changes = computed(() =>
    String(this.found()?.workItemId) === this.form.huId().trim() ? this.found() : null,
  );
  readonly groups = computed(() => (this.changes()?.groups || []).filter((group) => group.files.length > 0));
  readonly selected = computed(() => this.groups().filter((group) => this.isSelected(group)));
  /** La HU se consultó y no tiene cambios con archivos. */
  readonly hasNone = computed(() => !!this.changes() && !this.groups().length);
  /** Se ve la lista de cambios (aunque se desmarquen todos). */
  readonly isShown = computed(() => this.groups().length > 0 && !this.isIgnored());
  /** Se analizan estos cambios y no una rama elegida a mano. */
  readonly isUsed = computed(() => this.isShown() && this.selected().length > 0);

  /** Elementos vinculados que no son código de la HU, con el motivo. */
  readonly omitted = computed(() => this.changes()?.omitted ?? []);
  readonly emptyBranches = computed(() => this.changes()?.emptyBranches ?? []);

  /** GitHub limitó la búsqueda: el resultado puede estar incompleto. */
  readonly limitNote = computed(() => {
    const until = this.changes()?.limitedUntil;
    if (!until) return '';
    const date = new Date(until);
    const when = isNaN(date.getTime())
      ? 'en unos minutos'
      : `hacia las ${date.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}`;
    return `GitHub limitó algunas consultas: puede faltar código de la HU. Vuelve a importarla ${when}.`;
  });

  /** Lo recién consultado, para que el agente no lo pida otra vez; `undefined` si está viejo o incompleto. */
  fresh(): WorkItemChanges | undefined {
    const changes = this.changes();
    return changes && !changes.limitedUntil && Date.now() - this.foundAt < FRESH_MS ? changes : undefined;
  }

  isSelected(group: WorkItemChangeGroup): boolean {
    return !this.excluded().includes(changeGroupKey(group));
  }

  toggle(group: WorkItemChangeGroup): void {
    const key = changeGroupKey(group);
    this.excluded.update((keys) => (keys.includes(key) ? keys.filter((other) => other !== key) : [...keys, key]));
    this.context.discard('cambiaste los repositorios a analizar');
  }

  reset(): void {
    this.found.set(null);
    this.branchHint.set(null);
    this.isIgnored.set(false);
    this.excluded.set([]);
  }

  /** Busca los cambios de la HU; si no tiene, sugiere la rama que lleve su ID. Una búsqueda nueva reemplaza la anterior. */
  load(workItemId: number): void {
    this.search?.unsubscribe();
    this.branchHint.set(null);
    this.isLoading.set(true);
    this.search = this.repos
      .getWorkItemChanges(workItemId)
      .pipe(finalize(() => this.isLoading.set(false)))
      .subscribe({
        next: (changes) => {
          this.found.set(changes);
          this.foundAt = Date.now();
          // Índice del aplicativo de los repos de la HU, en segundo plano (no bloquea).
          this.repos.warmAppIndex(changes.groups.map((group) => group.repositoryName));
          if (this.hasNone()) void this.suggestBranch(workItemId);
        },
        error: (error: unknown) => {
          // Límite de GitHub: no es "la HU no tiene código"; se avisa y no se reintenta.
          if (asApiError(error).status === 429) this.picker.error.set(describeError(error, CODE_ERROR));
          else void this.suggestBranch(workItemId);
        },
      });
  }

  /** Es una ayuda: si no hay rama con el ID de la HU o la consulta falla, el usuario la elige. */
  private async suggestBranch(workItemId: number): Promise<void> {
    const links = await firstValueFrom(this.repos.getLinkedBranches(workItemId)).catch(() => []);
    if (!links.length || this.form.workItemId() !== workItemId) return;
    const [{ projectId, repositoryId, branch }] = links;
    await this.picker.preselect(projectId, { repositoryId, branch });
    this.branchHint.set(
      links.length > 1
        ? `La HU tiene ${links.length} ramas con su ID en GitHub; se preseleccionó "${branch}".`
        : `Rama con el ID de la HU en GitHub preseleccionada: "${branch}".`,
    );
  }
}
