import { Directive, inject } from '@angular/core';
import { finalize } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import {
  AzureRepoBranch,
  AzureRepoProject,
  AzureRepository,
  ContextSource,
  GithubCodeConnection,
  ExtraCodeTarget,
  WorkItemChangeGroup,
  WorkItemChanges,
  changeGroupKey,
} from '@domain/models/code-agent.model';
import { CriteriaState } from './criteria.state';

/** Código a analizar: cambios de la HU en GitHub y ramas elegidas a mano. */
@Directive()
export abstract class CodeTargetState extends CriteriaState {
  /** Descarta el contexto técnico porque cambió el código a analizar. */
  protected abstract clearCodeContext(notice?: string): void;
  protected abstract scheduleAutoExplore(delayMs?: number): void;

  private azureReposService = inject(AzureReposService);
  codeProjects: AzureRepoProject[] = [];
  codeRepositories: AzureRepository[] = [];
  codeBranches: AzureRepoBranch[] = [];
  codeProject: string = '';
  codeRepositoryId: string = '';
  codeBranch: string = '';
  codeLoadingTarget: boolean = false;
  /** Consultando los PRs/commits vinculados a la HU. */
  codeLoadingHuChanges: boolean = false;
  /** El usuario prefiere elegir otra rama aunque la HU tenga PRs/commits vinculados. */
  codeManualOverride: boolean = false;
  /** Ramas que el usuario agregó a mano: se analizan junto con los cambios de la HU. */
  codeExtraTargets: ExtraCodeTarget[] = [];
  /** Se está eligiendo (en la tarjeta de la HU) una rama más para agregar. */
  codeAddingTarget: boolean = false;
  /** Rama contra la que se comparan los cambios de la rama elegida ('' = la sugerida). */
  codeBaseBranchChoice: string = '';
  codeTargetError: string | null = null;
  codeLinkedBranchHint: string | null = null;
  /** PRs/commits vinculados a la HU: si existen, el agente analiza exactamente esos cambios. */
  codeHuChanges: WorkItemChanges | null = null;
  /** El código de la HU vive en GitHub (conexión en Configuración → GitHub). */
  githubCodeConnection: GithubCodeConnection | null = null;
  githubCodeChecked = false;
  /** GitHub limitó la búsqueda del código de la HU: el resultado puede estar incompleto. */
  codeHuLimitedUntil: string | null = null;
  /** Grupos de cambios de la HU que el usuario desmarcó (changeGroupKey). */
  codeExcludedGroups = new Set<string>();
  codeAgentError: string | null = null;

  get isManualCodeTargetReady(): boolean {
    return !!(this.codeProject && this.codeRepositoryId && this.codeBranch);
  }

  get hasHuChangeset(): boolean {
    return (
      String(this.codeHuChanges?.workItemId) === String(this.currentHuId).trim() &&
      !!this.codeHuChanges?.groups.some((group) => group.files.length > 0)
    );
  }

  /** Se analizan los PRs/commits de la HU (no la rama elegida a mano) y hay al menos un repo marcado. */
  get usesHuChangeset(): boolean {
    return (
      this.hasHuChangeset &&
      !this.codeManualOverride &&
      this.codeHuChangeGroups.some((group) => this.isChangeGroupSelected(group))
    );
  }

  /** Vista previa activa: la HU tiene cambios y no se eligió rama a mano (aunque se desmarquen todos). */
  get showsHuChangeset(): boolean {
    return this.hasHuChangeset && !this.codeManualOverride;
  }

  isChangeGroupSelected(group: WorkItemChangeGroup): boolean {
    return !this.codeExcludedGroups.has(changeGroupKey(group));
  }

  changeGroupPrs(group: WorkItemChangeGroup): string {
    return `PR ${group.prs.map((pr) => pr.id).join(', ')}`;
  }

  toggleChangeGroup(group: WorkItemChangeGroup): void {
    const key = changeGroupKey(group);
    if (this.codeExcludedGroups.has(key)) this.codeExcludedGroups.delete(key);
    else this.codeExcludedGroups.add(key);
    this.clearCodeContext('cambiaste los repositorios a analizar');
  }

  get isCodeTargetReady(): boolean {
    return this.usesHuChangeset || this.isManualCodeTargetReady || this.codeExtraTargets.length > 0;
  }

  // ── Ramas agregadas a mano (se suman a los cambios de la HU) ──

  /** Rama principal del repositorio elegido (contra la que se comparan las ramas agregadas). */
  get codeDefaultBranchName(): string {
    return this.codeRepositories.find((repo) => repo.id === this.codeRepositoryId)?.defaultBranch || '';
  }

  /**
   * Rama contra la que se toman los cambios de la rama elegida: la que el usuario
   * indique; si no, la rama destino que la HU ya usa en ese repositorio (p. ej.
   * "current"); y si no, la principal del repositorio.
   */
  get extraBaseBranch(): string {
    const exists = (name: string | undefined) =>
      !!name && name !== this.codeBranch && this.codeBranches.some((b) => b.name === name);
    if (exists(this.codeBaseBranchChoice)) return this.codeBaseBranchChoice;
    const huBase = this.codeHuChangeGroups.find((group) => group.repositoryId === this.codeRepositoryId)?.targetBranch;
    if (exists(huBase)) return huBase as string;
    return this.codeEffectiveBaseBranch;
  }

  /** La base la define la HU o el repositorio (no el usuario). */
  get extraBaseBranchIsSuggested(): boolean {
    return !this.codeBaseBranchChoice || this.codeBaseBranchChoice !== this.extraBaseBranch;
  }

  protected isExtraTargetDuplicate(repositoryId: string, branch: string): boolean {
    return this.codeExtraTargets.some((t) => t.repositoryId === repositoryId && t.branch === branch);
  }

  /** Por qué la selección actual no se puede agregar (null si se puede o aún está incompleta). */
  get extraTargetProblem(): string | null {
    if (!this.isManualCodeTargetReady) return null;
    if (!this.extraBaseBranch) {
      const main = this.codeDefaultBranchName;
      return main
        ? `Elige una rama distinta de la principal (${main}): se toman los cambios de la rama desde que salió de ella.`
        : 'Elige una rama distinta de la principal del repositorio.';
    }
    if (this.isExtraTargetDuplicate(this.codeRepositoryId, this.codeBranch)) return 'Esa rama ya está agregada.';
    return null;
  }

  get canAddExtraTarget(): boolean {
    return this.isManualCodeTargetReady && !this.extraTargetProblem;
  }

  private currentSelectionAsExtraTarget(): ExtraCodeTarget {
    const repository = this.codeRepositories.find((repo) => repo.id === this.codeRepositoryId);
    return {
      project: this.codeProject,
      repositoryId: this.codeRepositoryId,
      repositoryName: repository?.name || this.codeRepositoryId,
      branch: this.codeBranch,
      baseBranch: this.extraBaseBranch,
    };
  }

  /** Selección completa y válida que aún no se agregó a la lista: también se analiza. */
  get pendingExtraTarget(): ExtraCodeTarget | null {
    if (!this.canAddExtraTarget) return null;
    // Con cambios de la HU a la vista, una selección sobrante solo cuenta si se está agregando.
    if (this.showsHuChangeset && !this.codeAddingTarget) return null;
    return this.currentSelectionAsExtraTarget();
  }

  async startAddingTarget(): Promise<void> {
    this.codeAddingTarget = true;
    this.keepStepOpen('code');
    if (this.codeProjects.length === 0) {
      this.codeLoadingTarget = true;
      this.cdr.markForCheck();
      this.codeProjects = await firstValueFrom(this.azureReposService.listProjects()).catch(() => []);
      this.codeLoadingTarget = false;
    }
    // Se sugiere el proyecto donde se desarrolló la HU (lo más común es agregar otro repositorio del mismo).
    if (!this.codeProject) {
      const primary = this.codeHuChangeGroups[0];
      const project =
        this.codeProjects.find((p) => p.id === primary?.projectId) ||
        (this.codeProjects.length === 1 ? this.codeProjects[0] : undefined);
      if (project) this.onCodeProjectChange(project.name);
    }
    this.cdr.markForCheck();
  }

  cancelAddingTarget(): void {
    this.codeAddingTarget = false;
    this.codeBaseBranchChoice = '';
    this.codeRepositoryId = '';
    this.codeBranch = '';
    this.codeBranches = [];
  }

  /** Suma la rama elegida a la lista y deja los selectores listos para otra. */
  addExtraTarget(): void {
    if (!this.canAddExtraTarget) return;
    this.codeExtraTargets = [...this.codeExtraTargets, this.currentSelectionAsExtraTarget()];
    this.codeBaseBranchChoice = '';
    this.codeRepositoryId = '';
    this.codeBranch = '';
    this.codeBranches = [];
    this.codeAddingTarget = false;
    this.clearCodeContext('agregaste una rama');
    this.cdr.markForCheck();
  }

  removeExtraTarget(index: number): void {
    this.codeExtraTargets = this.codeExtraTargets.filter((_, i) => i !== index);
    this.clearCodeContext('quitaste una rama');
  }

  trackExtraTarget(_: number, target: ExtraCodeTarget): string {
    return `${target.repositoryId}|${target.branch}`;
  }

  /** La HU se consultó y no tiene PRs/commits con archivos. */
  /** Repo y rama a mano: solo después de buscar el código de la HU (sin resultado) o si el usuario lo eligió. */
  get showsManualPicker(): boolean {
    return (
      this.huHasNoChangeset ||
      this.codeManualOverride ||
      this.isManualCodeTargetReady ||
      this.codeExtraTargets.length > 0
    );
  }

  get huHasNoChangeset(): boolean {
    return String(this.codeHuChanges?.workItemId) === String(this.currentHuId).trim() && !this.hasHuChangeset;
  }

  get codeHuChangeGroups() {
    return (this.codeHuChanges?.groups || []).filter((group) => group.files.length > 0);
  }

  /** Último commit de la rama elegida a mano. */
  get codeSelectedCommit(): string {
    return this.codeBranches.find((branch) => branch.name === this.codeBranch)?.commitId || '';
  }

  /**
   * Rama contra la que se aíslan los cambios cuando se elige la rama a mano:
   * la rama principal del repositorio (develop/main/trunk), salvo que sea la misma.
   */
  get codeEffectiveBaseBranch(): string {
    const repository = this.codeRepositories.find((repo) => repo.id === this.codeRepositoryId);
    const base = repository?.defaultBranch || '';
    return base && base !== this.codeBranch && this.codeBranches.some((branch) => branch.name === base) ? base : '';
  }

  // ---------------------------------------------------------------------------
  // Contexto desde código fuente (Azure Repos + agente de exploración)
  // ---------------------------------------------------------------------------

  /** En GitHub el primer selector es la organización (owner). */
  get codeHuLimitedNote(): string {
    if (!this.codeHuLimitedUntil) return '';
    const date = new Date(this.codeHuLimitedUntil);
    const when = isNaN(date.getTime())
      ? 'en unos minutos'
      : `hacia las ${date.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}`;
    return `GitHub limitó algunas consultas: puede faltar código de la HU. Vuelve a importarla ${when}.`;
  }

  get codeProjectLabel(): string {
    return 'Organización';
  }

  get githubCodeMissing(): boolean {
    return (
      this.githubCodeChecked && (!this.githubCodeConnection || this.githubCodeConnection.status === 'disconnected')
    );
  }

  /** El código de la HU se lee solo de GitHub: se consulta la conexión para avisar si falta. */
  protected loadCodeProvider(): void {
    this.azureReposService.provider = 'github';
    this.azureReposService.getGithubConnection().subscribe({
      next: (connection) => {
        this.githubCodeConnection = connection;
        this.githubCodeChecked = true;
        // Con GitHub configurado, el flujo principal es "Criterios + código".
        if (
          connection &&
          connection.status === 'connected' &&
          !this.contextSourceTouched &&
          this.contextSource === 'criteria'
        ) {
          this.onContextSourceChange('criteria-code', false);
        }
        this.cdr.markForCheck();
      },
      error: () => {
        this.githubCodeChecked = true;
        this.cdr.markForCheck();
      },
    });
  }

  /** Al cambiar de HU, la rama y los cambios de la HU anterior no deben quedar seleccionados. */
  protected resetCodeTargetForNewHu(): void {
    if (this.codeHuChanges || this.isManualCodeTargetReady) {
      this.setFlowNotice(
        'code',
        'Cambiaste de HU: se descartó el código de la HU anterior y se buscan los PRs y commits de la nueva.',
      );
    }
    this.clearCodeContext('cambiaste de HU');
    this.codeHuChanges = null;
    this.codeHuLimitedUntil = null;
    this.codeTargetError = null;
    this.codeExcludedGroups = new Set<string>();
    this.codeManualOverride = false;
    this.codeExtraTargets = [];
    this.codeAddingTarget = false;
    this.codeLinkedBranchHint = null;
    this.codeRepositoryId = '';
    this.codeBranch = '';
    this.codeBranches = [];
  }

  /** Elegir otra rama aunque la HU tenga PRs: arranca con el repo/rama de la HU. */
  useManualCodeTarget(): void {
    this.codeManualOverride = true;
    this.codeExtraTargets = [];
    this.codeAddingTarget = false;
    this.clearCodeContext('cambiaste el origen del código');
    const primary = this.codeHuChangeGroups[0];
    if (primary && !this.isManualCodeTargetReady) {
      this.preselectCodeTarget(
        primary.projectId,
        primary.repositoryId,
        primary.sourceBranches[0] || primary.targetBranch,
      );
    }
  }

  useHuChangeset(): void {
    this.codeManualOverride = false;
    this.clearCodeContext('cambiaste el origen del código');
  }

  private async preselectCodeTarget(projectId: string, repositoryId: string, branch: string): Promise<void> {
    if (this.codeProjects.length === 0) {
      this.codeProjects = await firstValueFrom(this.azureReposService.listProjects()).catch(() => []);
    }
    const project = this.codeProjects.find((p) => p.id === projectId);
    if (project) {
      this.onCodeProjectChange(project.name, { repositoryId, branch });
    }
  }

  onContextSourceChange(source: ContextSource, byUser = true): void {
    if (byUser) this.contextSourceTouched = true;
    this.contextSource = source;
    this.codeAgentError = null;
    if (this.usesCodeContext && this.codeProjects.length === 0 && !this.codeLoadingTarget) {
      this.loadCodeProjects();
    }
    const huId = Number(this.currentHuId);
    if (this.usesCodeContext && !this.isCodeTargetReady && Number.isInteger(huId) && huId > 0) {
      this.loadHuCodeChanges(huId);
    }
  }

  loadCodeProjects(): void {
    this.codeLoadingTarget = true;
    this.codeTargetError = null;
    this.azureReposService
      .listProjects()
      .pipe(
        finalize(() => {
          this.codeLoadingTarget = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (projects) => {
          this.codeProjects = projects;
          if (projects.length === 1 && !this.codeProject) {
            this.onCodeProjectChange(projects[0].name);
          }
        },
        error: (error) => (this.codeTargetError = this.getCodeErrorMessage(error)),
      });
  }

  onCodeProjectChange(project: string, preselect?: { repositoryId: string; branch: string }): void {
    this.codeProject = project;
    this.codeRepositories = [];
    this.codeBranches = [];
    this.codeRepositoryId = '';
    this.codeBranch = '';
    this.clearCodeContext('cambiaste el proyecto');
    if (!project) return;

    this.codeLoadingTarget = true;
    this.codeTargetError = null;
    this.azureReposService
      .listRepositories(project)
      .pipe(
        finalize(() => {
          this.codeLoadingTarget = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (repositories) => {
          this.codeRepositories = repositories;
          const target = preselect && repositories.find((repo) => repo.id === preselect.repositoryId);
          if (target) {
            this.onCodeRepositoryChange(target.id, preselect!.branch);
          } else if (repositories.length === 1) {
            this.onCodeRepositoryChange(repositories[0].id);
          }
        },
        error: (error) => (this.codeTargetError = this.getCodeErrorMessage(error)),
      });
  }

  onCodeRepositoryChange(repositoryId: string, preferredBranch?: string): void {
    this.codeBaseBranchChoice = '';
    this.codeRepositoryId = repositoryId;
    this.codeBranches = [];
    this.codeBranch = '';
    this.clearCodeContext('cambiaste el repositorio');
    if (!repositoryId) return;

    const repository = this.codeRepositories.find((repo) => repo.id === repositoryId);
    if (repository) this.azureReposService.warmAppIndex([repository.name]);
    this.codeLoadingTarget = true;
    this.codeTargetError = null;
    this.azureReposService
      .listBranches(this.codeProject, repositoryId)
      .pipe(
        finalize(() => {
          this.codeLoadingTarget = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (branches) => {
          this.codeBranches = branches;
          const wanted = [preferredBranch, repository?.defaultBranch].find(
            (name) => name && branches.some((b) => b.name === name),
          );
          this.codeBranch = wanted || '';
          this.scheduleAutoExplore();
        },
        error: (error) => (this.codeTargetError = this.getCodeErrorMessage(error)),
      });
  }

  onCodeBranchChange(branch: string): void {
    this.codeBranch = branch;
    this.clearCodeContext('cambiaste la rama');
  }

  /**
   * Consulta los PRs/commits vinculados a la HU. Si hay cambios, el agente los
   * usa directamente (no hace falta elegir rama); si no, sugiere la rama vinculada.
   */
  protected loadHuCodeChanges(workItemId: number): void {
    this.codeLinkedBranchHint = null;
    this.codeLoadingHuChanges = true;
    const isCurrent = () => String(workItemId) === String(this.currentHuId).trim();
    this.azureReposService
      .getWorkItemChanges(workItemId)
      .pipe(
        finalize(() => {
          if (isCurrent()) this.codeLoadingHuChanges = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (changes) => {
          if (!isCurrent()) return;
          this.codeHuChanges = changes;
          this.codeHuLimitedUntil = changes.limitedUntil || null;
          this.scheduleAutoExplore();
          // Índice del aplicativo de los repos de la HU, en segundo plano (no bloquea).
          this.azureReposService.warmAppIndex(changes.groups.map((group) => group.repositoryName));
          // Con PRs/commits no hace falta cargar repositorios ni ramas: se analizan esos cambios.
          if (!changes.groups.some((group) => group.files.length > 0)) {
            this.suggestLinkedBranch(workItemId);
          }
        },
        error: (error) => {
          if (!isCurrent()) return;
          // Límite de GitHub: no es "la HU no tiene código"; se avisa y no se reintenta.
          if (error?.status === 429) {
            this.codeTargetError = this.getCodeErrorMessage(error);
            return;
          }
          this.suggestLinkedBranch(workItemId);
        },
      });
  }

  /** Autosugiere repo + rama a partir de las ramas vinculadas a la HU en Azure Boards. */
  private suggestLinkedBranch(workItemId: number): void {
    this.codeLinkedBranchHint = null;
    this.azureReposService.getLinkedBranches(workItemId).subscribe({
      next: async (links) => {
        if (links.length === 0 || String(workItemId) !== String(this.currentHuId).trim()) return;
        const link = links[0];
        await this.preselectCodeTarget(link.projectId, link.repositoryId, link.branch);
        this.codeLinkedBranchHint =
          links.length > 1
            ? `La HU tiene ${links.length} ramas con su ID en GitHub; se preseleccionó "${link.branch}".`
            : `Rama con el ID de la HU en GitHub preseleccionada: "${link.branch}".`;
        this.cdr.markForCheck();
      },
      // Sugerencia opcional: si falla, el usuario elige manualmente.
      error: () => {},
    });
  }

  protected getCodeErrorMessage(error: any): string {
    return error?.error?.message || error?.message || 'No fue posible consultar el código fuente.';
  }
}
