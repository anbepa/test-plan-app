import { inject } from '@angular/core';
import { DetailedTestCase, TestRunStatus } from '@domain/models/hu-data.model';
import { ToastService } from '@core/services/toast.service';
import { TestRunListState } from './test-run-list.state';
import { logError } from '@shared/utils/log-error';

/** Ventana para crear una ejecución: datos, etiquetas y selector de casos. */
export abstract class TestRunCreateState extends TestRunListState {
  protected toastService = inject(ToastService);

  // Create modal
  showCreateModal = false;
  createModalTab: 'run' | 'notes' = 'run';
  newRunName = '';
  newRunTags: string[] = [];
  tagInput = '';
  newRunStatus: TestRunStatus = 'Pending';
  newRunNotes = '';
  newRunIncludeAll = false;
  newRunSelectedTestCaseIds: string[] = [];
  showTestCaseSelector = false;
  testCaseSelectorSearch = '';
  isCreating = false;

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
    this.showTestCaseSelector = false;
    this.testCaseSelectorSearch = '';
  }

  closeCreateModal(): void {
    this.showCreateModal = false;
    this.showTestCaseSelector = false;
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

  onTagKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.addTag();
    }
  }

  openTestCaseSelector(): void {
    this.showTestCaseSelector = true;
    this.testCaseSelectorSearch = '';
  }

  closeTestCaseSelector(): void {
    this.showTestCaseSelector = false;
  }

  get testCases(): DetailedTestCase[] {
    return this.hu?.detailedTestCases || [];
  }

  get filteredTestCasesForSelector(): DetailedTestCase[] {
    if (!this.testCaseSelectorSearch.trim()) return this.testCases;
    const q = this.testCaseSelectorSearch.toLowerCase();
    return this.testCases.filter((tc) => tc.title.toLowerCase().includes(q));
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

  selectAllTestCases(): void {
    this.newRunSelectedTestCaseIds = this.filteredTestCasesForSelector.map((tc) => tc.dbId || tc.title);
  }

  getTestCaseShortId(tc: DetailedTestCase, index: number): string {
    if (tc.dbId) return 'tc-' + tc.dbId.substring(0, 8);
    return 'tc-' + index;
  }

  async createTestRun(): Promise<void> {
    if (!this.newRunName.trim() || !this.hu) return;
    this.isCreating = true;
    this.cdr.detectChanges();

    try {
      const userId = await this.getCurrentUserId();
      const runId = 'tr-' + crypto.randomUUID().replace(/-/g, '').substring(0, 12);
      const totalCases = this.newRunIncludeAll ? this.testCases.length : this.newRunSelectedTestCaseIds.length;

      await this.testRunRepo.create({
        id: runId,
        user_id: userId,
        hu_id: this.hu.id,
        hu_title: this.hu.title,
        test_plan_id: this.testPlanId,
        test_plan_title: this.testPlanTitle,
        name: this.newRunName.trim(),
        status: this.newRunStatus,
        notes: this.newRunNotes,
        tags: this.newRunTags,
        include_all_test_cases: this.newRunIncludeAll,
        selected_test_case_ids: this.newRunSelectedTestCaseIds,
        total_test_cases: totalCases,
        completed_test_cases: 0,
      });

      this.toastService.success('Test Run creado exitosamente');
      this.closeCreateModal();
      await this.loadTestRuns();
    } catch (err) {
      logError('Error creating test run', err);
      this.toastService.error('Error al crear el Test Run');
    } finally {
      this.isCreating = false;
      this.cdr.detectChanges();
    }
  }
}
