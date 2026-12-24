import { Injectable, computed, inject, signal } from '@angular/core';
import { AzureRepoBranch, AzureRepoProject, AzureRepository } from '@domain/models/code-agent.model';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { describeError } from '@shared/utils/error-message';
import { Observable, firstValueFrom } from 'rxjs';
import { TechContextStore } from './tech-context.store';

export const CODE_ERROR = 'No fue posible consultar el código fuente.';

/** Rama que debe quedar elegida al cargar una organización. */
export interface PreferredBranch {
  repositoryId: string;
  branch: string;
}

/** Selectores de organización, repositorio y rama: cada uno carga las opciones del siguiente. */
@Injectable()
export class BranchPickerStore {
  private readonly repos = inject(AzureReposService);
  private readonly context = inject(TechContextStore);

  readonly projects = signal<AzureRepoProject[]>([]);
  readonly repositories = signal<AzureRepository[]>([]);
  readonly branches = signal<AzureRepoBranch[]>([]);
  readonly project = signal('');
  readonly repositoryId = signal('');
  readonly branch = signal('');
  readonly error = signal<string | null>(null);
  private readonly requests = signal(0);
  readonly isLoading = computed(() => this.requests() > 0);

  readonly repository = computed(() => this.repositories().find(({ id }) => id === this.repositoryId()));
  /** Último commit de la rama elegida. */
  readonly commit = computed(() => this.branches().find(({ name }) => name === this.branch())?.commitId || '');
  readonly isComplete = computed(() => !!(this.project() && this.repositoryId() && this.branch()));

  /** Carga las organizaciones; si solo hay una, queda elegida. */
  async loadProjects(): Promise<void> {
    await this.ensureProjects();
    const [only, ...others] = this.projects();
    if (only && !others.length && !this.project()) await this.chooseProject(only.name);
  }

  /** Vuelve a pedir la lista que no se pudo cargar. */
  async reload(): Promise<void> {
    this.error.set(null);
    if (!this.projects().length) await this.loadProjects();
    else if (this.project() && !this.repositories().length) await this.chooseProject(this.project());
    else if (this.repositoryId() && !this.branches().length) await this.chooseRepository(this.repositoryId());
  }

  async ensureProjects(): Promise<void> {
    if (this.projects().length) return;
    const projects = await this.load(this.repos.listProjects());
    if (projects) this.projects.set(projects);
  }

  /** Deja elegida una rama que ya se conoce (la de la HU). */
  async preselect(projectId: string, preferred: PreferredBranch): Promise<void> {
    await this.ensureProjects();
    const project = this.projects().find(({ id }) => id === projectId);
    if (project) await this.chooseProject(project.name, preferred);
  }

  async chooseProject(name: string, preferred?: PreferredBranch): Promise<void> {
    this.project.set(name);
    this.repositories.set([]);
    this.clearRepository();
    this.context.discard('cambiaste el proyecto');
    if (!name) return;
    const repositories = await this.load(this.repos.listRepositories(name));
    if (!repositories || this.project() !== name) return;
    this.repositories.set(repositories);
    if (repositories.some(({ id }) => id === preferred?.repositoryId)) {
      await this.chooseRepository(preferred!.repositoryId, preferred!.branch);
    } else if (repositories.length === 1 && !this.repositoryId()) {
      await this.chooseRepository(repositories[0].id);
    }
  }

  /** Al cargar las ramas queda elegida la indicada o, si no, la principal del repositorio. */
  async chooseRepository(id: string, preferredBranch?: string): Promise<void> {
    this.clearRepository();
    this.repositoryId.set(id);
    this.context.discard('cambiaste el repositorio');
    if (!id) return;
    const repository = this.repository();
    if (repository) this.repos.warmAppIndex([repository.name]);
    const branches = await this.load(this.repos.listBranches(this.project(), id));
    if (!branches || this.repositoryId() !== id) return;
    this.branches.set(branches);
    const exists = (name = '') => branches.some((branch) => branch.name === name);
    if (exists(preferredBranch)) this.branch.set(preferredBranch!);
    else if (!this.branch() && exists(repository?.defaultBranch)) this.branch.set(repository!.defaultBranch);
  }

  chooseBranch(name: string): void {
    this.branch.set(name);
    this.context.discard('cambiaste la rama');
  }

  clearRepository(): void {
    this.repositoryId.set('');
    this.branch.set('');
    this.branches.set([]);
  }

  private async load<T>(request: Observable<T>): Promise<T | null> {
    this.error.set(null);
    this.requests.update((count) => count + 1);
    try {
      return await firstValueFrom(request);
    } catch (error) {
      this.error.set(describeError(error, CODE_ERROR));
      return null;
    } finally {
      this.requests.update((count) => count - 1);
    }
  }
}
