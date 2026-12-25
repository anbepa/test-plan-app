import { Injectable, computed, inject, signal } from '@angular/core';
import { CodeExplorationInput, ContextSource, GithubCodeConnection } from '@domain/models/code-agent.model';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { catchError, of } from 'rxjs';
import { BranchPickerStore } from './branch-picker.store';
import { ExtraBranchesStore } from './extra-branches.store';
import { HuChangesStore } from './hu-changes.store';
import { HuFormStore } from './hu-form.store';
import { StepPanelsStore } from './step-panels.store';
import { TechContextStore } from './tech-context.store';

/** Qué código se analiza: los cambios de la HU, las ramas agregadas o una rama elegida a mano. */
@Injectable()
export class CodeTargetStore {
  private readonly repos = inject(AzureReposService);
  private readonly form = inject(HuFormStore);
  private readonly changes = inject(HuChangesStore);
  private readonly picker = inject(BranchPickerStore);
  private readonly extras = inject(ExtraBranchesStore);
  private readonly context = inject(TechContextStore);
  private readonly panels = inject(StepPanelsStore);

  /** Conexión de Configuración → GitHub; `undefined` mientras se consulta. */
  private readonly connection = signal<GithubCodeConnection | null | undefined>(undefined);
  readonly isGithubMissing = computed(() => {
    const connection = this.connection();
    return connection !== undefined && (!connection || connection.status === 'disconnected');
  });
  /** El usuario eligió con qué generar: ya no se cambia solo. */
  private isSourceChosen = false;

  readonly isLoading = computed(() => this.changes.isLoading() || this.picker.isLoading());
  readonly isReady = computed(
    () => this.changes.isUsed() || this.picker.isComplete() || this.extras.targets().length > 0,
  );
  /** Los selectores aparecen después de buscar el código de la HU sin resultado, o si el usuario los pidió. */
  readonly showsPicker = computed(
    () =>
      !this.changes.isShown() &&
      (this.changes.hasNone() ||
        this.changes.isIgnored() ||
        this.picker.isComplete() ||
        !!this.extras.targets().length),
  );

  /** El código de la HU se lee solo de GitHub: con la conexión lista, se usa por defecto. */
  connect(): void {
    this.repos.provider = 'github';
    this.repos
      .getGithubConnection()
      .pipe(catchError(() => of(null)))
      .subscribe((connection) => {
        this.connection.set(connection);
        if (connection?.status === 'connected' && !this.isSourceChosen) this.useSource('criteria-code');
      });
  }

  chooseSource(source: ContextSource): void {
    this.isSourceChosen = true;
    this.useSource(source);
  }

  private useSource(source: ContextSource): void {
    this.form.source.set(source);
    this.context.error.set(null);
    if (!this.form.usesCode()) return;
    if (!this.picker.projects().length && !this.picker.isLoading()) void this.picker.loadProjects();
    if (!this.isReady()) this.searchChanges();
  }

  /** Busca el código de la HU si se va a usar. */
  searchChanges(): void {
    const workItemId = this.form.workItemId();
    if (workItemId && this.form.usesCode()) this.changes.load(workItemId);
  }

  /** Repite las consultas a GitHub que fallaron. */
  retry(): void {
    void this.picker.reload();
    if (!this.changes.changes()) this.searchChanges();
  }

  /** Al cambiar de HU no deben quedar elegidos ni la rama ni los cambios de la anterior. */
  resetForNewHu(): void {
    if (this.changes.changes() || this.picker.isComplete()) {
      this.panels.notify(
        'code',
        'Cambiaste de HU: se descartó el código de la HU anterior y se buscan los PRs y commits de la nueva.',
      );
    }
    this.context.discard('cambiaste de HU');
    this.changes.reset();
    this.extras.reset();
    this.picker.clearRepository();
    this.picker.error.set(null);
  }

  /** Elegir otra rama aunque la HU tenga cambios: arranca con el repositorio y la rama de la HU. */
  useOtherBranch(): void {
    const [group] = this.changes.groups();
    this.changes.isIgnored.set(true);
    this.extras.reset();
    this.context.discard('cambiaste el origen del código');
    if (this.picker.isComplete()) return;
    const branch = group.sourceBranches[0] || group.targetBranch;
    void this.picker.preselect(group.projectId, { repositoryId: group.repositoryId, branch });
  }

  useHuChanges(): void {
    this.changes.isIgnored.set(false);
    this.context.discard('cambiaste el origen del código');
  }

  /** Lo que el agente debe revisar. Con ramas agregadas se analiza el conjunto. */
  scope(): Omit<CodeExplorationInput, 'mode' | 'description' | 'acceptanceCriteria' | 'userRequest'> {
    const workItemId = this.form.workItemId() ?? undefined;
    const isShown = this.changes.isShown();
    const branches = this.extras.all();
    const isCombined =
      !!workItemId && branches.length > 0 && (this.extras.targets().length > 0 || this.changes.isUsed());
    if (isCombined || this.changes.isUsed()) {
      return {
        workItemId,
        excludedGroups: isShown ? this.changes.excluded() : undefined,
        extraTargets: isCombined ? branches : undefined,
        ignoreWorkItemGroups: isShown ? undefined : true,
        target: null,
      };
    }
    const target = { ...this.extras.selection(), commitId: this.picker.commit(), scopePath: '/' };
    return { target: this.picker.isComplete() ? target : null };
  }
}
