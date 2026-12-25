import { Injectable, computed, inject, signal } from '@angular/core';
import { LocalStorageService } from '@core/services/local-storage.service';
import { HUData } from '@domain/models/hu-data.model';
import {
  PLAN_SECTION_DEFAULTS,
  TestPlanCreationService,
  TestPlanDraft,
} from '@domain/usecases/plan/test-plan-creation.service';
import { GeneralSectionsConfigService } from '@domain/usecases/settings-sync/general-sections-config.service';

/** Datos con los que "Ver planes" abre esta pantalla para añadir HUs a un plan. */
export interface ExistingPlanState {
  appendToTestPlanId: string;
  testPlanTitle?: string;
  repositoryLink?: string;
  outOfScopeContent?: string;
  strategyContent?: string;
  limitationsContent?: string;
  assumptionsContent?: string;
  teamContent?: string;
  cellName?: string;
  huList?: HUData[];
  initialSprint?: string;
}

/** Plan que se está armando: uno nuevo o uno existente al que se le añaden HUs. */
@Injectable()
export class PlanDraftStore {
  private readonly creation = inject(TestPlanCreationService);
  private readonly config = inject(GeneralSectionsConfigService);
  private readonly storage = inject(LocalStorageService);

  /** Plan existente al que se le añaden HUs; `null` si es nuevo. */
  readonly planId = signal<string | null>(null);
  readonly draft = signal<TestPlanDraft>({
    ...PLAN_SECTION_DEFAULTS,
    title: '',
    cellName: '',
    repositoryLink: '',
    team: '',
    userStories: [],
  });
  readonly initialSprint = signal('');
  /** HUs nuevas que todavía no están en el plan guardado. */
  readonly pendingHus = signal(0);
  readonly totalHus = computed(() => this.draft().userStories.length);

  open(existing?: ExistingPlanState): void {
    const { repositoryLink, teamContent: team } = this.config.getConfig();
    this.patch({ repositoryLink, team });
    if (existing) this.fill(existing);
    // Los parámetros globales vienen de la base de datos: al llegar reemplazan solo los que no cambiaron.
    void this.config.ready().then((loaded) => {
      if (this.draft().repositoryLink === repositoryLink) this.patch({ repositoryLink: loaded.repositoryLink });
      if (this.draft().team === team) this.patch({ team: loaded.teamContent });
      if (this.totalHus()) this.updateTitle();
    });
  }

  private fill(existing: ExistingPlanState): void {
    const current = this.draft();
    const userStories = existing.huList ?? [];
    this.planId.set(existing.appendToTestPlanId);
    this.initialSprint.set(existing.initialSprint || userStories.at(-1)?.sprint || '');
    this.draft.set({
      title: existing.testPlanTitle || '',
      cellName: existing.cellName || '',
      repositoryLink: existing.repositoryLink || current.repositoryLink,
      outOfScope: existing.outOfScopeContent || current.outOfScope,
      strategy: existing.strategyContent || current.strategy,
      limitations: existing.limitationsContent || current.limitations,
      assumptions: existing.assumptionsContent || current.assumptions,
      team: existing.teamContent || current.team,
      userStories,
    });
  }

  setCell(cellName: string): void {
    this.patch({ cellName });
  }

  add(hu: HUData): void {
    this.patch({ userStories: [...this.draft().userStories, hu] });
    this.pendingHus.update((count) => count + 1);
    this.updateTitle();
    this.keepInBrowser();
  }

  /** Crea el plan o le añade las HUs nuevas al existente. */
  async save(): Promise<void> {
    const planId = this.planId();
    const saved = planId ? await this.creation.update(planId, this.draft()) : await this.creation.create(this.draft());
    if (!saved) throw new Error('No se recibió ID del plan guardado');
    this.pendingHus.set(0);
  }

  /** Nombre según la plantilla de Configuración; un plan existente conserva el suyo. */
  private updateTitle(): void {
    const { title, userStories } = this.draft();
    if (!this.planId() || !title) this.patch({ title: this.creation.planTitle(userStories) });
  }

  private patch(change: Partial<TestPlanDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...change }));
  }

  private keepInBrowser(): void {
    const draft = this.draft();
    this.storage.autoSaveTestPlanState({
      testPlanTitle: draft.title,
      huList: draft.userStories,
      repositoryLink: draft.repositoryLink,
      outOfScopeContent: draft.outOfScope,
      strategyContent: draft.strategy,
      limitationsContent: draft.limitations,
      assumptionsContent: draft.assumptions,
      teamContent: draft.team,
      lastUpdated: new Date().toISOString(),
    });
  }
}
