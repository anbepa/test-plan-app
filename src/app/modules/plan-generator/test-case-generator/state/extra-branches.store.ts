import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { ExtraCodeTarget } from '@domain/models/code-agent.model';
import { BranchPickerStore } from './branch-picker.store';
import { HuChangesStore } from './hu-changes.store';
import { StepPanelsStore } from './step-panels.store';
import { TechContextStore } from './tech-context.store';

/** Ramas que el usuario agrega a mano: se analizan junto con los cambios de la HU. */
@Injectable()
export class ExtraBranchesStore {
  private readonly picker = inject(BranchPickerStore);
  private readonly changes = inject(HuChangesStore);
  private readonly context = inject(TechContextStore);
  private readonly panels = inject(StepPanelsStore);

  readonly targets = signal<ExtraCodeTarget[]>([]);
  /** Se está eligiendo, junto a los cambios de la HU, una rama más. */
  readonly isAdding = signal(false);

  /** Rama base que indicó el usuario; se olvida al cambiar de repositorio. */
  readonly chosenBase = linkedSignal<string, string>({
    source: this.picker.repositoryId,
    computation: () => '',
  });
  /**
   * Rama contra la que se toman los cambios de la elegida: la que indique el usuario; si no, la rama
   * destino que la HU ya usa en ese repositorio; y si no, la principal del repositorio.
   */
  readonly base = computed(() => {
    const names = this.picker.branches().map(({ name }) => name);
    const group = this.changes.groups().find(({ repositoryId }) => repositoryId === this.picker.repositoryId());
    const options = [this.chosenBase(), group?.targetBranch, this.picker.repository()?.defaultBranch];
    return options.find((name) => !!name && name !== this.picker.branch() && names.includes(name)) ?? '';
  });
  readonly isBaseSuggested = computed(() => this.chosenBase() !== this.base());

  /** Por qué la rama elegida no se puede agregar; `null` si se puede o si aún falta elegirla. */
  readonly problem = computed(() => {
    if (!this.picker.isComplete()) return null;
    if (!this.base()) {
      const main = this.picker.repository()?.defaultBranch;
      return main
        ? `Elige una rama distinta de la principal (${main}): se toman los cambios de la rama desde que salió de ella.`
        : 'Elige una rama distinta de la principal del repositorio.';
    }
    const isRepeated = this.targets().some(
      ({ repositoryId, branch }) => repositoryId === this.picker.repositoryId() && branch === this.picker.branch(),
    );
    return isRepeated ? 'Esa rama ya está agregada.' : null;
  });
  readonly canAdd = computed(() => this.picker.isComplete() && !this.problem());

  readonly selection = computed<ExtraCodeTarget>(() => ({
    project: this.picker.project(),
    repositoryId: this.picker.repositoryId(),
    repositoryName: this.picker.repository()?.name || this.picker.repositoryId(),
    branch: this.picker.branch(),
    baseBranch: this.base(),
  }));
  /**
   * Rama elegida que aún no se agregó: también se analiza. Con los cambios de la HU a la vista, solo
   * cuenta si se está agregando.
   */
  readonly pending = computed(() =>
    this.canAdd() && (!this.changes.isShown() || this.isAdding()) ? this.selection() : null,
  );
  /** Las agregadas y la que está por agregarse. */
  readonly all = computed(() => {
    const pending = this.pending();
    return pending ? [...this.targets(), pending] : this.targets();
  });

  /** Abre los selectores con la organización donde se desarrolló la HU. */
  async start(): Promise<void> {
    this.isAdding.set(true);
    this.panels.keepOpen('code');
    await this.picker.ensureProjects();
    if (this.picker.project()) return;
    const projects = this.picker.projects();
    const project =
      projects.find(({ id }) => id === this.changes.groups()[0]?.projectId) ??
      (projects.length === 1 ? projects[0] : undefined);
    if (project) await this.picker.chooseProject(project.name);
  }

  cancel(): void {
    this.isAdding.set(false);
    this.picker.clearRepository();
  }

  /** Suma la rama elegida a la lista y deja los selectores listos para otra. */
  add(): void {
    if (!this.canAdd()) return;
    const target = this.selection();
    this.targets.update((targets) => [...targets, target]);
    this.cancel();
    this.context.discard('agregaste una rama');
  }

  remove(target: ExtraCodeTarget): void {
    this.targets.update((targets) => targets.filter((other) => other !== target));
    this.context.discard('quitaste una rama');
  }

  reset(): void {
    this.targets.set([]);
    this.isAdding.set(false);
  }
}
