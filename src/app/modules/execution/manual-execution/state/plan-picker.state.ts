import { sprintNumber } from '@shared/utils/plan-title';
import { inject } from '@angular/core';
import { DetailedTestCase } from '@domain/models/hu-data.model';
import { ToastService } from '@core/services/toast.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { PlanNode, HuNode } from './manual-execution.types';
import { RunsListState } from './runs-list.state';
import { logError } from '@shared/utils/log-error';

/** Selector de plan e historia de usuario para crear una ejecución. */
export abstract class PlanPickerState extends RunsListState {
  protected toastService = inject(ToastService);
  protected databaseService = inject(DatabaseService);
  protected mapperService = inject(TestPlanMapperService);
  newRunName = '';
  newRunSelectedTestCaseIds: string[] = [];
  testCaseSelectorSearch = '';
  // Plan/HU tree for selector (paginado y con búsqueda en el servidor)
  planTree: PlanNode[] = [];
  selectedHuNode: HuNode | null = null;
  isLoadingPlans = false;
  isLoadingMorePlans = false;
  isLoadingTestCases = false;
  planSearch = '';
  planTotal = 0;
  private planPage = 1;
  private readonly planPageSize = 25;
  private planSearchTimer: any = null;
  private planRequestSeq = 0;

  // ── Load Plan Tree ──

  /**
   * Carga los planes del selector por páginas (25) y con búsqueda en el servidor.
   * Antes se traían hasta 500 planes con todas sus HUs (descripción y criterios
   * incluidos) de una sola vez: lento con muchos planes y los demás no aparecían.
   */
  async loadPlanTree(reset = true): Promise<void> {
    const seq = ++this.planRequestSeq;
    if (reset) {
      this.planPage = 1;
      this.isLoadingPlans = true;
    } else {
      this.planPage++;
      this.isLoadingMorePlans = true;
    }
    this.cdr.detectChanges();

    try {
      const term = this.planSearch.trim();
      const result = await this.databaseService.getPlansForPicker(term, this.planPage, this.planPageSize);
      if (seq !== this.planRequestSeq) return; // llegó una búsqueda más reciente

      const matched = new Set(result.matchedHuIds);
      const nodes: PlanNode[] = (result.data || []).map((plan: any) => {
        const stories = [...(plan.user_stories || [])].sort((x: any, y: any) => (x.position ?? 0) - (y.position ?? 0));
        const hus = this.mapperService.mapDbTestPlanToHUList({ ...plan, user_stories: stories });
        const huNodes: HuNode[] = hus.map((hu) => ({
          id: hu.id,
          dbUuid: hu.dbUuid || '',
          title: hu.title,
          hu,
          testPlanId: plan.id || '',
          testPlanTitle: plan.title || '',
          testCasesCount: hu.testCasesCount || 0,
        }));
        return {
          id: plan.id || '',
          title: plan.title || 'Sin título',
          label: this.shortPlanLabel(plan.title || '', huNodes),
          createdAt: plan.created_at || '',
          // Al buscar, se abren los planes cuyas HUs coinciden para ver el resultado directo.
          expanded: !!term && (huNodes.some((h) => matched.has(h.dbUuid)) || result.data.length <= 3),
          hus: huNodes,
        };
      });

      this.planTree = reset ? nodes : [...this.planTree, ...nodes];
      this.planTotal = result.count;
    } catch (err) {
      logError('Error loading plan tree', err);
      if (!reset) this.planPage--;
      this.toastService.error('Error al cargar los planes de prueba');
    } finally {
      if (seq === this.planRequestSeq) {
        this.isLoadingPlans = false;
        this.isLoadingMorePlans = false;
      }
      this.cdr.detectChanges();
    }
  }

  get hasMorePlans(): boolean {
    return this.planTree.length < this.planTotal;
  }

  loadMorePlans(): void {
    if (this.isLoadingMorePlans || this.isLoadingPlans || !this.hasMorePlans) return;
    this.loadPlanTree(false);
  }

  onPlanSearchChange(): void {
    clearTimeout(this.planSearchTimer);
    this.planSearchTimer = setTimeout(() => this.loadPlanTree(true), 300);
  }

  clearPlanSearch(): void {
    this.planSearch = '';
    clearTimeout(this.planSearchTimer);
    this.loadPlanTree(true);
  }

  /**
   * Nombre corto del plan a partir de su última HU ("HU 7932235 · Sprint 256"),
   * independiente de la plantilla configurada para el título.
   */
  shortPlanLabel(title: string, hus: HuNode[]): string {
    const last = hus[hus.length - 1];
    if (last?.id) {
      const sprint = sprintNumber(last.hu.sprint);
      return sprint ? `HU ${last.id} · Sprint ${sprint}` : `HU ${last.id}`;
    }
    return title || 'Sin título';
  }

  togglePlanNode(plan: PlanNode): void {
    plan.expanded = !plan.expanded;
  }

  async selectHuNode(huNode: HuNode): Promise<void> {
    this.selectedHuNode = huNode;
    this.newRunSelectedTestCaseIds = [];
    this.testCaseSelectorSearch = '';

    // Lazy load test cases if they are not loaded yet but we know they exist
    if (
      (!huNode.hu.detailedTestCases || huNode.hu.detailedTestCases.length === 0) &&
      huNode.hu.testCasesCount &&
      huNode.hu.testCasesCount > 0
    ) {
      try {
        this.isLoadingTestCases = true;
        this.cdr.detectChanges();

        const fullHuDb = await this.databaseService.getUserStoryWithTestCases(huNode.dbUuid || '');
        if (fullHuDb) {
          huNode.hu.detailedTestCases = (fullHuDb.test_cases || []).map((tc: any) => ({
            dbId: tc.id,
            title: tc.title,
            preconditions: tc.preconditions,
            steps: (tc.test_case_steps || []).map((step: any) => ({
              dbId: step.id,
              numero_paso: step.step_number,
              accion: step.action,
            })),
            expectedResults: tc.expected_results,
          }));
        }
      } catch (err) {
        logError('Error lazy loading test cases for HU', err);
        this.toastService.error('Error al cargar los casos de prueba de la HU');
      } finally {
        this.isLoadingTestCases = false;
        this.cdr.detectChanges();
      }
    }

    // Lo habitual es ejecutar todos los casos: quedan marcados y se pueden desmarcar.
    if (this.selectedHuNode === huNode) {
      this.newRunSelectedTestCaseIds = this.selectedHuTestCases.map((tc) => tc.dbId || tc.title);
      if (!this.newRunName.trim()) {
        this.newRunName = `Ejecución HU ${huNode.id}`;
      }
      this.cdr.detectChanges();
    }
  }

  get selectedHuTestCases(): DetailedTestCase[] {
    return this.selectedHuNode?.hu?.detailedTestCases || [];
  }

  get filteredTestCasesForSelector(): DetailedTestCase[] {
    const cases = this.selectedHuTestCases;
    if (!this.testCaseSelectorSearch.trim()) return cases;
    const q = this.testCaseSelectorSearch.toLowerCase();
    return cases.filter((tc) => tc.title.toLowerCase().includes(q) || (tc.dbId && tc.dbId.toLowerCase().includes(q)));
  }

  isTestCaseSelected(tc: DetailedTestCase): boolean {
    const id = tc.dbId || tc.title;
    return this.newRunSelectedTestCaseIds.includes(id);
  }

  toggleTestCaseSelection(tc: DetailedTestCase): void {
    const id = tc.dbId || tc.title;
    const idx = this.newRunSelectedTestCaseIds.indexOf(id);
    if (idx >= 0) {
      this.newRunSelectedTestCaseIds.splice(idx, 1);
    } else {
      this.newRunSelectedTestCaseIds.push(id);
    }
  }

  /** Estado de la casilla "Seleccionar todos" sobre los casos visibles (respeta el filtro). */
  get selectAllState(): 'all' | 'some' | 'none' {
    const visible = this.filteredTestCasesForSelector;
    if (!visible.length) return 'none';
    const n = visible.filter((tc) => this.isTestCaseSelected(tc)).length;
    return n === 0 ? 'none' : n === visible.length ? 'all' : 'some';
  }

  toggleSelectAllTestCases(): void {
    const visibleIds = this.filteredTestCasesForSelector.map((tc) => tc.dbId || tc.title);
    if (this.selectAllState === 'all') {
      const hide = new Set(visibleIds);
      this.newRunSelectedTestCaseIds = this.newRunSelectedTestCaseIds.filter((id) => !hide.has(id));
    } else {
      this.newRunSelectedTestCaseIds = Array.from(new Set([...this.newRunSelectedTestCaseIds, ...visibleIds]));
    }
  }
}
