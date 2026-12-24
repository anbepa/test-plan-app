import { TestRunStatus } from '@domain/models/hu-data.model';
import { PlanPickerState } from './plan-picker.state';
import { logError } from '@shared/utils/log-error';

/** Formulario de nueva ejecución. */
export abstract class CreateRunState extends PlanPickerState {
  // Create modal
  showCreateModal = false;
  createModalTab: 'run' | 'notes' = 'run';
  newRunTags: string[] = [];
  tagInput = '';
  newRunStatus: TestRunStatus = 'Pending';
  newRunNotes = '';
  newRunIncludeAll = false;
  isCreating = false;
  showTagInput = false;

  // ── Create Test Run ──

  openCreateModal(): void {
    this.showCreateModal = true;
    this.createModalTab = 'run';
    this.newRunName = '';
    this.newRunTags = [];
    this.tagInput = '';
    this.newRunStatus = 'Pending';
    this.newRunNotes = '';
    this.newRunIncludeAll = false;
    this.newRunSelectedTestCaseIds = [];
    this.testCaseSelectorSearch = '';
    this.selectedHuNode = null;
    this.showTagInput = false;
    // Siempre se recarga la primera página: refleja planes creados desde la última vez.
    this.planSearch = '';
    this.loadPlanTree(true);
  }

  closeCreateModal(): void {
    this.showCreateModal = false;
  }

  addTag(): void {
    const tag = this.tagInput.trim();
    if (tag && !this.newRunTags.includes(tag) && this.newRunTags.length < 10) {
      this.newRunTags.push(tag);
      this.tagInput = '';
    }
  }

  removeTag(index: number): void {
    this.newRunTags.splice(index, 1);
  }

  togglePredefinedTag(tag: string): void {
    const idx = this.newRunTags.indexOf(tag);
    if (idx >= 0) {
      this.newRunTags.splice(idx, 1);
    } else if (this.newRunTags.length < 10) {
      this.newRunTags.push(tag);
    }
  }

  onTagKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.addTag();
      this.showTagInput = false;
    }
  }

  toggleTagInput(): void {
    this.showTagInput = !this.showTagInput;
    if (!this.showTagInput) this.tagInput = '';
  }

  async createTestRun(): Promise<void> {
    if (!this.newRunName.trim() || !this.selectedHuNode) {
      this.toastService.warning('Selecciona un plan/HU y asigna un nombre');
      return;
    }
    this.isCreating = true;
    this.cdr.detectChanges();

    try {
      const userId = await this.getCurrentUserId();
      const hu = this.selectedHuNode.hu;
      const includeAll = this.newRunSelectedTestCaseIds.length === 0;
      const totalCases = includeAll ? hu.detailedTestCases?.length || 0 : this.newRunSelectedTestCaseIds.length;

      const runId = 'tr-' + crypto.randomUUID().replace(/-/g, '').substring(0, 12);

      await this.testRunRepo.create({
        id: runId,
        user_id: userId,
        hu_id: hu.dbUuid || hu.id,
        hu_title: hu.title,
        test_plan_id: this.selectedHuNode.testPlanId,
        test_plan_title: this.selectedHuNode.testPlanTitle,
        name: this.newRunName.trim(),
        status: this.newRunStatus,
        notes: this.newRunNotes,
        tags: this.newRunTags,
        include_all_test_cases: includeAll,
        selected_test_case_ids: this.newRunSelectedTestCaseIds,
        total_test_cases: totalCases,
        completed_test_cases: 0,
      });

      this.toastService.success('Ejecución creada exitosamente');
      this.closeCreateModal();
      await this.loadTestRuns();
    } catch (err) {
      logError('Error creating test run', err);
      this.toastService.error('Error al crear la ejecución');
    } finally {
      this.isCreating = false;
      this.cdr.detectChanges();
    }
  }
}
