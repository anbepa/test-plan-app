import { ExecutionStep, TestCaseExecution } from '@shared/models/hu-data.model';

import { CaseListState } from './case-list.state';

/** Edición de escenarios y pasos: títulos, detalle, agregar, eliminar y reordenar. */
export abstract class CaseEditingState extends CaseListState {
  showDeleteTestCaseModal = false;
  testCaseToDelete: TestCaseExecution | null = null;

  draggedStepIndex: number | null = null;
  draggedTestCaseIndex: number | null = null;
  editingTestCaseId: string | null = null;
  editingStepId: string | null = null;

  // ── Edición de detalle del escenario (título, precondiciones/datos, resultado esperado) ──
  showScenarioDetailsModal = false;
  scenarioDetailsTarget: TestCaseExecution | null = null;
  scenarioDetailsDraft = { title: '', preconditions: '', expectedResults: '' };

  deleteTestCase(tc: TestCaseExecution, event: MouseEvent): void {
    event.stopPropagation();
    this.testCaseToDelete = tc;
    this.showDeleteTestCaseModal = true;
  }

  async confirmDeleteTestCase(): Promise<void> {
    if (!this.execution || !this.testCaseToDelete) return;

    try {
      // 1. Collect all evidence IDs inside this test case to delete them from storage
      const evidenceIds: string[] = [];
      this.testCaseToDelete.steps.forEach((step) => {
        if (step.evidences) {
          step.evidences.forEach((ev) => evidenceIds.push(ev.id));
        }
      });

      // 2. Delete evidences from Supabase storage
      if (evidenceIds.length > 0) {
        await this.storageService.cleanupOrphanedImages(evidenceIds);
      }

      // 3. Mark as deleted in the execution object to prevent re-sync
      if (!this.execution.deletedTestCaseDbIds) this.execution.deletedTestCaseDbIds = [];
      if (!this.execution.deletedTestCaseTitles) this.execution.deletedTestCaseTitles = [];

      if (this.testCaseToDelete.dbId) {
        if (!this.execution.deletedTestCaseDbIds.includes(this.testCaseToDelete.dbId)) {
          this.execution.deletedTestCaseDbIds.push(this.testCaseToDelete.dbId);
        }
      }

      // Siempre guardar el título como fallback de eliminación
      const normalizedTitle = this.testCaseToDelete.title.trim().toLowerCase();
      if (!this.execution.deletedTestCaseTitles.includes(normalizedTitle)) {
        this.execution.deletedTestCaseTitles.push(normalizedTitle);
      }

      // 4. Remove from local execution object
      const index = this.execution.testCases.findIndex(
        (tc) =>
          (this.testCaseToDelete?.dbId && tc.dbId === this.testCaseToDelete.dbId) ||
          tc.testCaseId === this.testCaseToDelete?.testCaseId,
      );

      if (index >= 0) {
        this.execution.testCases.splice(index, 1);

        // Adjust active indexes if necessary
        if (this.activeTestCaseIndex >= this.execution.testCases.length) {
          this.activeTestCaseIndex = Math.max(0, this.execution.testCases.length - 1);
        }
        this.activeStepIndex = 0;
      }

      // 5. Save updated execution to Supabase IMMEDIATELY (bypass debounce)
      this.execution.updatedAt = Date.now();
      await this.storageService.saveExecutionNow(this.execution);

      // 6. Update UI stats and state
      this.persistExecutionContext();
      await this.updateStats();
      this.syncTestRunStatus();

      this.toastService.success('Escenario eliminado de la ejecución');
    } catch (error) {
      console.error('Error al eliminar escenario:', error);
      this.toastService.error('Error al eliminar el escenario');
    } finally {
      this.testCaseToDelete = null;
      this.showDeleteTestCaseModal = false;
      this.cdr.markForCheck();
    }
  }

  startEditingTitle(tc: TestCaseExecution, event: MouseEvent, el: HTMLElement): void {
    event.stopPropagation();
    this.editingTestCaseId = tc.testCaseId;
    setTimeout(() => {
      el.focus();
      // Seleccionar todo el texto para facilitar la edición
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }, 0);
  }

  async finishEditingTitle(tc: TestCaseExecution, event: any): Promise<void> {
    this.editingTestCaseId = null;
    const newTitle = event.target.innerText.trim();
    if (newTitle && newTitle !== tc.title) {
      tc.title = newTitle;
      this.execution!.updatedAt = Date.now();
      await this.storageService.saveExecutionNow(this.execution!);
      this.persistExecutionContext();
      this.toastService.success('Título actualizado');
    } else {
      // Restaurar el texto original si se dejó vacío o no cambió
      event.target.innerText = tc.title;
    }
  }

  startEditingStepAction(step: ExecutionStep, event: MouseEvent, el: HTMLElement): void {
    event.stopPropagation();
    this.editingStepId = step.stepId;
    setTimeout(() => {
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }, 0);
  }

  async finishEditingStepAction(step: ExecutionStep, event: any): Promise<void> {
    this.editingStepId = null;
    const newAction = event.target.innerText.trim();
    if (newAction && newAction !== step.accion) {
      step.accion = newAction;
      this.execution!.updatedAt = Date.now();
      await this.storageService.saveExecutionNow(this.execution!);
      this.persistExecutionContext();
      this.toastService.success('Paso actualizado');
    } else {
      event.target.innerText = step.accion;
    }
  }

  async updateStepAction(step: ExecutionStep, event: any): Promise<void> {
    const newAction = event.target.innerText.trim();
    if (newAction && newAction !== step.accion) {
      step.accion = newAction;
      await this.autoSaveExecutionState();
      this.toastService.success('Paso actualizado');
    }
  }

  async deleteStep(tcIndex: number, stepIndex: number, event: MouseEvent): Promise<void> {
    event.stopPropagation();
    if (!this.execution) return;
    const tc = this.execution.testCases[tcIndex];
    if (!tc || tc.steps.length <= 1) {
      this.toastService.warning('Un escenario debe tener al menos un paso');
      return;
    }

    const step = tc.steps[stepIndex];

    // Cleanup evidence from storage
    if (step.evidences && step.evidences.length > 0) {
      const evidenceIds = step.evidences.map((ev) => ev.id);
      await this.storageService.cleanupOrphanedImages(evidenceIds);
    }

    tc.steps.splice(stepIndex, 1);

    // Re-number steps
    tc.steps.forEach((s, idx) => (s.numero_paso = idx + 1));

    if (this.activeTestCaseIndex === tcIndex && this.activeStepIndex >= tc.steps.length) {
      this.activeStepIndex = tc.steps.length - 1;
    }

    await this.autoSaveExecutionState();
    await this.updateStats();
    this.toastService.success('Paso eliminado');
  }

  // --- Drag & Drop Steps ---
  onStepDragStart(tcIndex: number, stepIndex: number): void {
    this.draggedTestCaseIndex = tcIndex;
    this.draggedStepIndex = stepIndex;
  }

  onStepDragOver(event: DragEvent): void {
    event.preventDefault();
  }

  async onStepDrop(tcIndex: number, targetStepIndex: number): Promise<void> {
    if (
      this.draggedTestCaseIndex !== tcIndex ||
      this.draggedStepIndex === null ||
      this.draggedStepIndex === targetStepIndex ||
      !this.execution
    )
      return;

    const tc = this.execution.testCases[tcIndex];
    const movedStep = tc.steps.splice(this.draggedStepIndex, 1)[0];
    tc.steps.splice(targetStepIndex, 0, movedStep);

    // Re-number
    tc.steps.forEach((s, idx) => (s.numero_paso = idx + 1));

    this.activeStepIndex = targetStepIndex;
    this.draggedStepIndex = null;
    this.draggedTestCaseIndex = null;

    await this.autoSaveExecutionState();
    this.toastService.success('Pasos reordenados');
  }

  // --- Agregar Pasos y Escenarios ---

  /** Genera un identificador único (con fallback si crypto.randomUUID no existe). */
  private generateLocalId(prefix: string): string {
    const rand =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}_${rand}`;
  }

  /**
   * Agrega un paso nuevo (en blanco) a un escenario existente.
   * Persiste inmediatamente en BD (JSONB de plan_executions).
   */
  async addStep(tcIndex: number, event?: MouseEvent): Promise<void> {
    if (event) event.stopPropagation();
    if (!this.execution) return;

    const tc = this.execution.testCases[tcIndex];
    if (!tc) return;

    const newStep: ExecutionStep = {
      stepId: this.generateLocalId('step'),
      numero_paso: tc.steps.length + 1,
      accion: 'Nuevo paso',
      status: 'pending',
      notes: '',
      evidences: [],
    };

    tc.steps.push(newStep);

    // Activar el paso recién creado para edición/evidencias
    this.activeTestCaseIndex = tcIndex;
    this.activeStepIndex = tc.steps.length - 1;

    await this.autoSaveExecutionState();
    await this.updateStats();
    this.toastService.success('Paso agregado');
  }

  /**
   * Agrega un escenario (test case) nuevo en blanco con un paso inicial.
   * Persiste inmediatamente en BD (JSONB de plan_executions).
   */
  async addTestCase(event?: MouseEvent): Promise<void> {
    if (event) event.stopPropagation();
    if (!this.execution) return;

    const newTestCase: TestCaseExecution = {
      testCaseId: this.generateLocalId('tc'),
      title: 'Nuevo escenario',
      preconditions: '',
      expectedResults: '',
      status: 'pending',
      steps: [
        {
          stepId: this.generateLocalId('step'),
          numero_paso: 1,
          accion: 'Nuevo paso',
          status: 'pending',
          notes: '',
          evidences: [],
        },
      ],
    };

    this.execution.testCases.push(newTestCase);

    const newIndex = this.execution.testCases.length - 1;
    this.expandedTestCaseIndex = newIndex;
    this.activeTestCaseIndex = newIndex;
    this.activeStepIndex = 0;

    // Reset de filtros para asegurar que el nuevo escenario sea visible
    this.statusFilter = 'all';
    this.searchQuery = '';
    this.onFilterChange();

    // Ir a la última página donde quedó el nuevo escenario
    this.currentPage = this.totalPages;

    await this.autoSaveExecutionState();
    await this.updateStats();
    this.toastService.success('Escenario agregado');
  }

  // ════════════════════════════════════════════════════════════════════
  // Detalle del escenario (título, precondiciones / datos, resultado esperado)
  // ════════════════════════════════════════════════════════════════════

  openScenarioDetails(tc: TestCaseExecution, event?: MouseEvent): void {
    if (event) event.stopPropagation();
    this.scenarioDetailsTarget = tc;
    this.scenarioDetailsDraft = {
      title: tc.title || '',
      preconditions: tc.preconditions || '',
      expectedResults: tc.expectedResults || '',
    };
    this.showScenarioDetailsModal = true;
  }

  closeScenarioDetails(): void {
    this.showScenarioDetailsModal = false;
    this.scenarioDetailsTarget = null;
  }

  async saveScenarioDetails(): Promise<void> {
    const tc = this.scenarioDetailsTarget;
    if (!tc || !this.execution) return;
    const title = this.scenarioDetailsDraft.title.trim();
    if (!title) {
      this.toastService.warning('El título del escenario no puede quedar vacío');
      return;
    }
    tc.title = title;
    tc.preconditions = this.scenarioDetailsDraft.preconditions;
    tc.expectedResults = this.scenarioDetailsDraft.expectedResults;
    this.execution.updatedAt = Date.now();
    await this.storageService.saveExecutionNow(this.execution);
    this.persistExecutionContext();
    this.closeScenarioDetails();
    this.toastService.success('Escenario actualizado');
    this.cdr.markForCheck();
  }
}
