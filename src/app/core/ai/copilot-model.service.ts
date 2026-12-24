import { Injectable, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { SessionService } from '@core/auth/session.service';
import { type GitHubModel, effortLabel } from '@domain/models/github-models.model';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import { asApiError } from '@shared/utils/error-message';
import { AiProvidersService } from './ai-providers.service';

/** La opción «Automático» del catálogo de Copilot. */
const AUTO_MODEL = 'auto';

/** Cómo clasifica Copilot sus modelos, dicho por lo que le importa a quien elige. */
const MODEL_GROUPS = [
  { category: 'lightweight', label: 'Rápidos · gastan menos' },
  { category: 'versatile', label: 'Equilibrados' },
  { category: 'powerful', label: 'Más capaces · gastan más' },
];

export interface ModelGroup {
  label: string;
  models: GitHubModel[];
}

/**
 * Modelo de Copilot y su esfuerzo. Se eligen en el chat, se guardan en la cuenta del usuario y valen
 * para toda la app (los agentes y la generación de planes).
 */
@Injectable({ providedIn: 'root' })
export class CopilotModelService {
  private readonly api = inject(GitHubModelsIntegrationService);
  private readonly session = inject(SessionService);
  private readonly provider = toSignal(inject(AiProvidersService).activeProviderId$);

  private readonly models = signal<readonly GitHubModel[]>([]);
  /** Nivel de esfuerzo guardado para cada modelo. */
  private readonly efforts = signal<Record<string, string>>({});
  private loadedFor = '';
  private inFlight: Promise<void> | null = null;

  /** Solo hay qué elegir cuando responde Copilot. */
  readonly active = computed(() => this.provider() === 'github-models');
  readonly selectedId = signal('');
  readonly saving = signal(false);
  readonly error = signal('');

  /** El modelo elegido; vacío si la lista ya no lo trae. */
  readonly selected = computed(() => this.models().find((model) => model.id === this.selectedId()));
  readonly loaded = computed(() => this.models().length > 0);
  /** «Automático» no deja elegir el esfuerzo: Copilot decide el modelo en cada pregunta. */
  readonly isAutomatic = computed(() => this.selectedId() === AUTO_MODEL);
  readonly automatic = computed(() => this.models().find((model) => model.id === AUTO_MODEL));

  readonly groups = computed<ModelGroup[]>(() => {
    const models = this.models().filter((model) => model.id !== AUTO_MODEL);
    const known = new Set(MODEL_GROUPS.map((group) => group.category));
    return [
      ...MODEL_GROUPS.map(({ category, label }) => ({ label, models: models.filter((m) => m.category === category) })),
      { label: 'Otros', models: models.filter((m) => !known.has(m.category ?? '')) },
    ].filter((group) => group.models.length);
  });

  /** Niveles que admite el modelo elegido, con el predeterminado marcado. Vacío si no deja elegirlo. */
  readonly effortOptions = computed(() => {
    const model = this.selected();
    return (model?.efforts ?? []).map((level) => ({
      level,
      label: effortLabel(level) + (level === model?.defaultEffort ? ' (predeterminado)' : ''),
    }));
  });

  /** El nivel con el que trabaja el modelo elegido: el guardado o su predeterminado. */
  readonly effort = computed(() => {
    const model = this.selected();
    const saved = this.efforts()[this.selectedId()];
    return saved && model?.efforts?.includes(saved) ? saved : (model?.defaultEffort ?? '');
  });

  /** Trae el catálogo y lo elegido. Se repite al abrir cada chat: pudo cambiar en otra pestaña. */
  load(): Promise<void> {
    this.inFlight ??= this.fetch().finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  /** Olvida lo cargado, por ejemplo al desconectar la cuenta. */
  clear(): void {
    this.models.set([]);
    this.efforts.set({});
    this.selectedId.set('');
    this.error.set('');
  }

  chooseModel(id: string): Promise<void> {
    const previous = this.selectedId();
    this.selectedId.set(id);
    return this.save({ selectedModel: id }, () => this.selectedId.set(previous));
  }

  chooseEffort(level: string): Promise<void> {
    const previous = this.efforts();
    this.efforts.set({ ...previous, [this.selectedId()]: level });
    return this.save({ selectedModel: this.selectedId(), effort: level }, () => this.efforts.set(previous));
  }

  private async fetch(): Promise<void> {
    const userId = await this.session.sessionUserId();
    if (userId !== this.loadedFor) this.clear();
    this.loadedFor = userId;
    this.error.set('');
    try {
      const { models, efforts, selectedModel, source } = await firstValueFrom(this.api.listModels());
      this.models.set(models);
      this.efforts.set(efforts ?? {});
      this.selectedId.set(selectedModel ?? '');
      // Cuenta recién conectada: queda un modelo que sí responde. Una lista sin verificar no decide.
      if (!selectedModel && models.length && source !== 'fallback') await this.chooseModel(models[0].id);
    } catch (error) {
      this.error.set(asApiError(error).error?.message || 'No se pudieron cargar los modelos de Copilot.');
    }
  }

  private async save(preferences: { selectedModel: string; effort?: string }, undo: () => void): Promise<void> {
    this.saving.set(true);
    this.error.set('');
    try {
      await firstValueFrom(this.api.updatePreferences(preferences));
    } catch (error) {
      undo();
      this.error.set(asApiError(error).error?.message || 'No se pudo guardar el cambio de modelo.');
    } finally {
      this.saving.set(false);
    }
  }
}
