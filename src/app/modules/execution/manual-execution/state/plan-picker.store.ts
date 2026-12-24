import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import type { TestPlanPickerRow } from '@domain/models/test-plan/gateway/test-plan.gateway';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { logError } from '@shared/utils/log-error';
import { sprintNumber } from '@shared/utils/plan-title';
import { RunFormStore } from '../../runs/run-form.store';

export interface PlanNode {
  id: string;
  title: string;
  /** Nombre corto y distinguible (p. ej. "HU 7932235 · Sprint 256"). */
  label: string;
  createdAt: string;
  expanded: boolean;
  hus: HuNode[];
}

export interface HuNode {
  id: string;
  dbUuid: string;
  title: string;
  hu: HUData;
  testPlanId: string;
  testPlanTitle: string;
  testCasesCount: number;
}

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;

/** Selector de plan e HU de la corrida nueva: por páginas y con búsqueda en el servidor. */
@Injectable()
export class PlanPickerStore {
  private readonly form = inject(RunFormStore);
  private readonly toast = inject(ToastService);
  private readonly database = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);

  readonly plans = signal<PlanNode[]>([]);
  readonly total = signal(0);
  readonly search = signal('');
  readonly isLoading = signal(false);
  readonly isLoadingMore = signal(false);
  readonly hasMore = computed(() => this.plans().length < this.total());

  readonly selectedHu = signal<HuNode | null>(null);
  readonly isLoadingCases = signal(false);

  private page = 1;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private lastRequest = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  /** Empieza de nuevo: siempre recarga la primera página, con los planes creados desde la última vez. */
  open(): void {
    this.selectedHu.set(null);
    this.clearSearch();
  }

  async load(reset = true): Promise<void> {
    const request = ++this.lastRequest;
    const page = reset ? 1 : this.page + 1;
    this.isLoading.set(reset);
    this.isLoadingMore.set(!reset);
    try {
      const term = this.search().trim();
      const result = await this.database.getPlansForPicker(term, page, PAGE_SIZE);
      if (request !== this.lastRequest) return; // llegó una búsqueda más reciente

      const matched = new Set(result.matchedHuIds);
      const rows = result.data || [];
      // Al buscar, se abren los planes cuyas HUs coinciden para ver el resultado directo.
      const nodes = rows
        .map((row) => this.toNode(row))
        .map((node) => ({
          ...node,
          expanded: !!term && (rows.length <= 3 || node.hus.some((hu) => matched.has(hu.dbUuid))),
        }));
      this.plans.update((plans) => (reset ? nodes : [...plans, ...nodes]));
      this.total.set(result.count);
      this.page = page;
    } catch (error) {
      logError('Error al cargar los planes de prueba', error);
      this.toast.error('Error al cargar los planes de prueba');
    } finally {
      if (request === this.lastRequest) {
        this.isLoading.set(false);
        this.isLoadingMore.set(false);
      }
    }
  }

  private toNode(plan: TestPlanPickerRow): PlanNode {
    const title = plan.title || '';
    const stories = [...(plan.user_stories || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const hus = this.mapper.mapDbTestPlanToHUList({ ...plan, user_stories: stories }).map((hu) => ({
      id: hu.id,
      dbUuid: hu.dbUuid || '',
      title: hu.title,
      hu,
      testPlanId: plan.id || '',
      testPlanTitle: title,
      testCasesCount: hu.testCasesCount || 0,
    }));
    return {
      id: plan.id || '',
      title: title || 'Sin título',
      label: planLabel(title, hus),
      createdAt: plan.created_at || '',
      expanded: false,
      hus,
    };
  }

  loadMore(): void {
    if (this.isLoadingMore() || this.isLoading() || !this.hasMore()) return;
    void this.load(false);
  }

  onSearchChange(search: string): void {
    this.search.set(search);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.load(), SEARCH_DELAY_MS);
  }

  clearSearch(): void {
    this.search.set('');
    clearTimeout(this.searchTimer);
    void this.load();
  }

  togglePlan(plan: PlanNode): void {
    this.plans.update((plans) => plans.map((p) => (p === plan ? { ...p, expanded: !p.expanded } : p)));
  }

  async selectHu(node: HuNode): Promise<void> {
    this.selectedHu.set(node);
    this.form.setCases([]);
    const cases = await this.casesOf(node);
    if (this.selectedHu() !== node) return; // mientras cargaba se eligió otra HU

    // Lo habitual es ejecutar todos los casos: quedan marcados y se pueden desmarcar.
    this.form.setCases(cases);
    this.form.selectVisibleCases();
    if (!this.form.name().trim()) this.form.name.set(`Ejecución HU ${node.id}`);
  }

  /** La lista de planes no trae los casos: se piden al elegir la HU y se guardan para no repetir la consulta. */
  private async casesOf(node: HuNode): Promise<DetailedTestCase[]> {
    const pending = !node.hu.detailedTestCases?.length && !!node.hu.testCasesCount;
    this.isLoadingCases.set(pending);
    if (!pending) return node.hu.detailedTestCases ?? [];
    try {
      const hu = await this.loadHu(node.dbUuid);
      node.hu = { ...node.hu, detailedTestCases: hu?.detailedTestCases ?? [] };
      return node.hu.detailedTestCases ?? [];
    } catch (error) {
      logError('Error al cargar los casos de prueba de la HU', error);
      this.toast.error('Error al cargar los casos de prueba de la HU');
      return [];
    } finally {
      if (this.selectedHu() === node) this.isLoadingCases.set(false);
    }
  }

  /** HU con sus casos y pasos ordenados, o `null` si ya no existe. */
  async loadHu(dbUuid: string): Promise<HUData | null> {
    const story = await this.database.getUserStoryWithTestCases(dbUuid);
    return story ? (this.mapper.mapDbTestPlanToHUList({ user_stories: [story] })[0] ?? null) : null;
  }
}

/**
 * Nombre corto del plan a partir de su última HU ("HU 7932235 · Sprint 256"),
 * independiente de la plantilla configurada para el título.
 */
function planLabel(title: string, hus: HuNode[]): string {
  const last = hus.at(-1);
  if (!last?.id) return title || 'Sin título';
  const sprint = sprintNumber(last.hu.sprint);
  return sprint ? `HU ${last.id} · Sprint ${sprint}` : `HU ${last.id}`;
}
