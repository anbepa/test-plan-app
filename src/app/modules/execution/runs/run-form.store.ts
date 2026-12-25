import { Injectable, computed, inject, signal } from '@angular/core';
import { SessionService } from '@core/auth/session.service';
import { ToastService } from '@core/services/toast.service';
import { DetailedTestCase, HUData, TestRunStatus } from '@domain/models/hu-data.model';
import { TestRunGateway } from '@domain/models/test-run/gateway/test-run.gateway';
import { logError } from '@shared/utils/log-error';
import { testCaseId } from './run.utils';
import { RunsStore } from './runs.store';

export const MAX_TAGS = 10;

/** De qué HU y plan es la corrida que se va a crear. */
export interface NewRunTarget {
  hu: HUData;
  huId: string;
  testPlanId: string;
  testPlanTitle: string;
  includeAllCases: boolean;
}

/** Formulario de una corrida nueva: nombre, etiquetas, estado, notas y casos que incluye. */
@Injectable()
export class RunFormStore {
  private readonly runs = inject(RunsStore);
  private readonly session = inject(SessionService);
  private readonly testRuns = inject(TestRunGateway);
  private readonly toast = inject(ToastService);

  readonly isOpen = signal(false);
  readonly isCreating = signal(false);
  readonly name = signal('');
  readonly tags = signal<string[]>([]);
  readonly tagInput = signal('');
  readonly status = signal<TestRunStatus>('Pending');
  readonly notes = signal('');

  readonly cases = signal<DetailedTestCase[]>([]);
  readonly caseSearch = signal('');
  readonly selectedCaseIds = signal<string[]>([]);
  readonly visibleCases = computed(() => {
    const query = this.caseSearch().toLowerCase();
    return query.trim() ? this.cases().filter((tc) => tc.title.toLowerCase().includes(query)) : this.cases();
  });

  /** Estado de la casilla "Seleccionar todos" sobre los casos visibles (respeta el filtro). */
  readonly selectAllState = computed<'all' | 'some' | 'none'>(() => {
    const visible = this.visibleCases();
    const selected = visible.filter((tc) => this.isCaseSelected(tc)).length;
    if (!selected) return 'none';
    return selected === visible.length ? 'all' : 'some';
  });

  open(cases: DetailedTestCase[] = []): void {
    this.name.set('');
    this.tags.set([]);
    this.tagInput.set('');
    this.status.set('Pending');
    this.notes.set('');
    this.setCases(cases);
    this.isOpen.set(true);
  }

  close(): void {
    this.isOpen.set(false);
  }

  /** Cambia los casos disponibles y quita la selección y el filtro anteriores. */
  setCases(cases: DetailedTestCase[]): void {
    this.cases.set(cases);
    this.selectedCaseIds.set([]);
    this.caseSearch.set('');
  }

  addTag(): void {
    const tag = this.tagInput().trim();
    if (!tag || this.tags().includes(tag) || this.tags().length >= MAX_TAGS) return;
    this.tags.update((tags) => [...tags, tag]);
    this.tagInput.set('');
  }

  removeTag(tag: string): void {
    this.tags.update((tags) => tags.filter((t) => t !== tag));
  }

  toggleTag(tag: string): void {
    if (this.tags().includes(tag)) this.removeTag(tag);
    else if (this.tags().length < MAX_TAGS) this.tags.update((tags) => [...tags, tag]);
  }

  isCaseSelected(tc: DetailedTestCase): boolean {
    return this.selectedCaseIds().includes(testCaseId(tc));
  }

  toggleCase(tc: DetailedTestCase): void {
    const id = testCaseId(tc);
    this.selectedCaseIds.update((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  }

  selectVisibleCases(): void {
    this.selectedCaseIds.set(this.visibleCases().map(testCaseId));
  }

  /** Marca o desmarca los casos visibles sin tocar los que el filtro oculta. */
  toggleVisibleCases(): void {
    const visible = this.visibleCases().map(testCaseId);
    const hidden = this.selectedCaseIds().filter((id) => !visible.includes(id));
    this.selectedCaseIds.set(this.selectAllState() === 'all' ? hidden : [...hidden, ...visible]);
  }

  async create(target: NewRunTarget, texts: { success: string; error: string }): Promise<void> {
    this.isCreating.set(true);
    try {
      const selected = this.selectedCaseIds();
      await this.testRuns.create({
        id: 'tr-' + crypto.randomUUID().replace(/-/g, '').substring(0, 12),
        user_id: await this.session.requireUserId('No authenticated user'),
        hu_id: target.huId,
        hu_title: target.hu.title,
        test_plan_id: target.testPlanId,
        test_plan_title: target.testPlanTitle,
        name: this.name().trim(),
        status: this.status(),
        notes: this.notes(),
        tags: this.tags(),
        include_all_test_cases: target.includeAllCases,
        selected_test_case_ids: selected,
        total_test_cases: target.includeAllCases ? this.cases().length : selected.length,
        completed_test_cases: 0,
      });
      this.toast.success(texts.success);
      this.close();
      await this.runs.load();
    } catch (error) {
      logError(texts.error, error);
      this.toast.error(texts.error);
    } finally {
      this.isCreating.set(false);
    }
  }
}
