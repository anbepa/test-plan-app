import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { DetailedTestCase, HUData, TestRun } from '@domain/models/hu-data.model';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { EmptyStateComponent } from '@ui/widgets/empty-state/empty-state.component';
import { LoaderComponent } from '@ui/widgets/loader/loader.component';
import { ModalComponent } from '@ui/widgets/modal/modal.component';
import { PaginatorComponent } from '@ui/widgets/paginator/paginator.component';
import { MAX_TAGS, RunFormStore } from '../runs/run-form.store';
import { RunSelectionStore } from '../runs/run-selection.store';
import {
  STATUS_OPTIONS,
  huForRun,
  longTimeAgo,
  progressPercent,
  runDate,
  statusClass,
  statusLabel,
} from '../runs/run.utils';
import { RunsStore } from '../runs/runs.store';

/** De dónde se llegó a la pantalla. Se guarda en la pestaña para que sobreviva a una recarga. */
interface RunsContext {
  hu: HUData;
  testPlanId: string;
  testPlanTitle: string;
}

const CONTEXT_KEY = 'test_runs_context';

/** Corridas de una HU: crear, ejecutar y eliminar. */
@Component({
  selector: 'app-test-runs',
  imports: [
    NgClass,
    FormsModule,
    ConfirmationModalComponent,
    LoaderComponent,
    EmptyStateComponent,
    PaginatorComponent,
    ModalComponent,
  ],
  providers: [RunsStore, RunSelectionStore, RunFormStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './test-runs.component.html',
  styleUrls: [
    './styles/header-table.scss',
    './styles/bulk-pagination-states.scss',
    './styles/create-modal.scss',
    './styles/case-selector.scss',
    './styles/responsive.scss',
  ],
})
export class TestRunsComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  readonly runs = inject(RunsStore);
  readonly selection = inject(RunSelectionStore);
  readonly form = inject(RunFormStore);

  private context: RunsContext | null = null;
  readonly createTab = signal<'run' | 'notes'>('run');
  readonly includeAllCases = signal(false);
  readonly showCaseSelector = signal(false);

  protected readonly maxTags = MAX_TAGS;
  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly statusLabel = statusLabel;
  protected readonly statusClass = statusClass;
  protected readonly progressPercent = progressPercent;
  protected readonly runDate = runDate;
  protected readonly timeAgo = longTimeAgo;

  ngOnInit(): void {
    this.context = this.contextFromNavigation() ?? restoreContext();
    if (!this.context) {
      this.toast.warning('No se encontró la HU seleccionada');
      this.runs.isLoading.set(false);
      return;
    }
    const { hu, testPlanId, testPlanTitle } = this.context;
    void this.runs.open({
      huId: hu.id,
      testPlanId,
      testPlanTitle,
      searchIn: (run) => [run.name, run.id, ...run.tags],
    });
  }

  /** Solo cuenta el estado de una navegación en curso, no el que haya quedado en `history.state`. */
  private contextFromNavigation(): RunsContext | null {
    const state = this.router.getCurrentNavigation()?.extras?.state;
    if (!state?.['hu']) return null;
    const context: RunsContext = {
      hu: state['hu'],
      testPlanId: state['testPlanId'] || '',
      testPlanTitle: state['testPlanTitle'] || '',
    };
    saveContext(context);
    return context;
  }

  openCreateModal(): void {
    this.form.open(this.context?.hu.detailedTestCases);
    this.createTab.set('run');
    this.includeAllCases.set(false);
    this.showCaseSelector.set(false);
  }

  closeCreateModal(): void {
    this.form.close();
    this.showCaseSelector.set(false);
  }

  openCaseSelector(): void {
    this.form.caseSearch.set('');
    this.showCaseSelector.set(true);
  }

  protected shortCaseId(tc: DetailedTestCase, index: number): string {
    return 'tc-' + (tc.dbId ? tc.dbId.substring(0, 8) : index);
  }

  async createRun(): Promise<void> {
    if (!this.form.name().trim() || !this.context) return;
    const { hu, testPlanId, testPlanTitle } = this.context;
    await this.form.create(
      { hu, huId: hu.id, testPlanId, testPlanTitle, includeAllCases: this.includeAllCases() },
      { success: 'Test Run creado exitosamente', error: 'Error al crear el Test Run' },
    );
  }

  executeRun(run: TestRun): void {
    if (!this.context) return;
    this.router.navigate(['/viewer/execute-plan'], {
      state: {
        ...this.context,
        hu: huForRun(this.context.hu, run),
        testRunId: run.id,
        testRunName: run.name,
        executionId: run.executionId,
        forceNewExecution: !run.executionId,
      },
    });
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    const id = this.context?.testPlanId;
    if (id) this.router.navigate(['/viewer'], { queryParams: { id } });
    else this.goToPlansList();
  }

  goToHuScenarios(): void {
    if (!this.context) return;
    const { hu, testPlanId } = this.context;
    this.router.navigate(['/viewer/hu-scenarios'], {
      queryParams: { huId: hu.dbUuid || hu.id, testPlanId },
      state: { ...this.context },
    });
  }
}

function saveContext(context: RunsContext): void {
  try {
    sessionStorage.setItem(CONTEXT_KEY, JSON.stringify(context));
  } catch {
    // Sin espacio en el navegador: solo se pierde el contexto al recargar.
  }
}

function restoreContext(): RunsContext | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(CONTEXT_KEY) || 'null');
    if (!saved?.hu) return null;
    return { hu: saved.hu, testPlanId: saved.testPlanId || '', testPlanTitle: saved.testPlanTitle || '' };
  } catch {
    return null;
  }
}
