import { Injectable, computed, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { TestCaseExecution } from '@domain/models/hu-data.model';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import { logError } from '@shared/utils/log-error';
import { DeletionStore } from './deletion.store';
import { CaseListStore } from './case-list.store';
import { ExecutionStore } from './execution.store';
import { blankCase, blankStep, moveStep, renumber } from './execution.utils';

type CaseDetails = Pick<TestCaseExecution, 'title' | 'preconditions' | 'expectedResults'>;

/** Edición de escenarios y pasos: título, detalle, agregar, eliminar y reordenar. */
@Injectable()
export class CaseEditingStore {
  private readonly exec = inject(ExecutionStore);
  private readonly deletion = inject(DeletionStore);
  private readonly list = inject(CaseListStore);
  private readonly storage = inject(ExecutionStorageService);
  private readonly toast = inject(ToastService);

  /** Texto que se edita en su lugar: el título de un escenario o la acción de un paso. */
  readonly editingCaseId = signal<string | null>(null);
  readonly editingStepId = signal<string | null>(null);

  private readonly toDelete = signal<number | null>(null);
  readonly showDeleteModal = computed(() => this.toDelete() !== null);

  /** Copia del detalle que se edita en la ventana; `null` si está cerrada. */
  readonly details = signal<CaseDetails | null>(null);
  private detailsIndex = -1;

  private dragged: { caseIndex: number; stepIndex: number } | null = null;

  // ── Escenarios ──

  async addCase(): Promise<void> {
    const cases = this.exec.cases();
    this.exec.update({ testCases: [...cases, blankCase()] });
    this.exec.activate(cases.length, 0);
    this.list.reveal(cases.length);
    await this.exec.saveProgress();
    this.toast.success('Escenario agregado');
  }

  askToDelete(index: number): void {
    this.toDelete.set(index);
  }

  cancelDelete(): void {
    this.toDelete.set(null);
  }

  /** Elimina el escenario con sus evidencias y lo recuerda para que no vuelva al sincronizar con la HU. */
  async confirmDelete(): Promise<void> {
    const index = this.toDelete();
    const execution = this.exec.execution();
    const tc = index === null ? undefined : execution?.testCases[index];
    if (index === null || !execution || !tc) return;
    try {
      const evidenceIds = tc.steps.flatMap((step) => (step.evidences || []).map((evidence) => evidence.id));
      if (evidenceIds.length) await this.storage.cleanupOrphanedImages(evidenceIds);

      const title = tc.title.trim().toLowerCase();
      this.exec.update({
        deletedTestCaseDbIds: withItem(execution.deletedTestCaseDbIds, tc.dbId),
        deletedTestCaseTitles: withItem(execution.deletedTestCaseTitles, title),
        testCases: this.exec.cases().filter((_, i) => i !== index),
      });
      this.list.expanded.update((expanded) => indexAfterRemoving(expanded, index));
      this.exec.activate(Math.max(0, indexAfterRemoving(this.exec.activeCase(), index)), 0);
      await this.exec.saveProgress();
      this.toast.success('Escenario eliminado de la ejecución');
    } catch (error) {
      logError('Error al eliminar escenario', error);
      this.toast.error('Error al eliminar el escenario');
    } finally {
      this.toDelete.set(null);
    }
  }

  openDetails(index: number): void {
    const { title, preconditions, expectedResults } = this.exec.cases()[index];
    this.detailsIndex = index;
    this.details.set({
      title: title || '',
      preconditions: preconditions || '',
      expectedResults: expectedResults || '',
    });
  }

  patchDetails(change: Partial<CaseDetails>): void {
    this.details.update((details) => details && { ...details, ...change });
  }

  closeDetails(): void {
    this.details.set(null);
  }

  async saveDetails(): Promise<void> {
    const details = this.details();
    if (!details) return;
    const title = details.title.trim();
    if (!title) {
      this.toast.warning('El título del escenario no puede quedar vacío');
      return;
    }
    this.exec.patchCase(this.detailsIndex, { ...details, title });
    await this.exec.save();
    this.closeDetails();
    this.toast.success('Escenario actualizado');
  }

  // ── Texto editado en su lugar ──

  editTitle(testCaseId: string, field: HTMLElement): void {
    this.editingCaseId.set(testCaseId);
    selectText(field);
  }

  async finishTitle(index: number, field: HTMLElement): Promise<void> {
    const tc = this.exec.cases()[index];
    if (!tc || this.editingCaseId() !== tc.testCaseId) return;
    this.editingCaseId.set(null);
    const title = editedText(field, tc.title);
    if (!title) return;
    this.exec.patchCase(index, { title });
    await this.exec.save();
    this.toast.success('Título actualizado');
  }

  editStep(stepId: string, field: HTMLElement): void {
    this.editingStepId.set(stepId);
    selectText(field);
  }

  async finishStep(caseIndex: number, stepIndex: number, field: HTMLElement): Promise<void> {
    const step = this.exec.cases()[caseIndex]?.steps[stepIndex];
    if (!step || this.editingStepId() !== step.stepId) return;
    this.editingStepId.set(null);
    const accion = editedText(field, step.accion);
    if (!accion) return;
    this.exec.patchStep(caseIndex, stepIndex, { accion });
    await this.exec.save();
    this.toast.success('Paso actualizado');
  }

  // ── Pasos ──

  async addStep(caseIndex: number): Promise<void> {
    const steps = this.exec.cases()[caseIndex]?.steps;
    if (!steps) return;
    this.exec.patchCase(caseIndex, { steps: [...steps, blankStep(steps.length + 1)] });
    this.exec.activate(caseIndex, steps.length);
    await this.exec.saveProgress();
    this.toast.success('Paso agregado');
  }

  askToDeleteStep(caseIndex: number, stepIndex: number): void {
    const steps = this.exec.cases()[caseIndex]?.steps ?? [];
    if (steps.length <= 1) return void this.deleteStep(caseIndex, stepIndex);
    const evidences = steps[stepIndex].evidences?.length ?? 0;
    this.deletion.ask({
      title: `Eliminar el paso ${stepIndex + 1}`,
      message: evidences
        ? `Se borrará el paso con ${evidences === 1 ? 'su evidencia' : `sus ${evidences} evidencias`}. No se puede deshacer.`
        : 'Se borrará el paso de esta ejecución. No se puede deshacer.',
      run: () => this.deleteStep(caseIndex, stepIndex),
    });
  }

  async deleteStep(caseIndex: number, stepIndex: number): Promise<void> {
    const steps = this.exec.cases()[caseIndex]?.steps ?? [];
    if (steps.length <= 1) {
      this.toast.warning('Un escenario debe tener al menos un paso');
      return;
    }
    const evidenceIds = (steps[stepIndex].evidences || []).map((evidence) => evidence.id);
    if (evidenceIds.length) await this.storage.cleanupOrphanedImages(evidenceIds);
    this.exec.patchCase(caseIndex, { steps: renumber(steps.filter((_, i) => i !== stepIndex)) });
    if (this.exec.activeCase() === caseIndex) this.exec.normalizeActive();
    await this.exec.saveProgress();
    this.toast.success('Paso eliminado');
  }

  startDrag(caseIndex: number, stepIndex: number): void {
    this.dragged = { caseIndex, stepIndex };
  }

  async dropStep(caseIndex: number, stepIndex: number): Promise<void> {
    const dragged = this.dragged;
    if (dragged?.caseIndex !== caseIndex || dragged.stepIndex === stepIndex) return;
    this.dragged = null;
    this.exec.patchCase(caseIndex, {
      steps: moveStep(this.exec.cases()[caseIndex].steps, dragged.stepIndex, stepIndex),
    });
    this.exec.activeStep.set(stepIndex);
    await this.exec.saveProgress();
    this.toast.success('Pasos reordenados');
  }
}

/** Lugar que ocupa ahora un escenario después de quitar otro; -1 si es el que se quitó. */
function indexAfterRemoving(index: number, removed: number): number {
  if (index === removed) return -1;
  return index > removed ? index - 1 : index;
}

function withItem(list: string[] = [], item?: string): string[] {
  return !item || list.includes(item) ? list : [...list, item];
}

/** Texto nuevo del campo; si quedó vacío o igual, el campo vuelve a mostrar el que tenía. */
function editedText(field: HTMLElement, current: string): string | null {
  const text = field.innerText.trim();
  if (text && text !== current) return text;
  field.textContent = current;
  return null;
}

/** Enfoca un texto recién hecho editable y lo deja seleccionado. */
function selectText(field: HTMLElement): void {
  setTimeout(() => {
    field.focus();
    window.getSelection()?.selectAllChildren(field);
  });
}
