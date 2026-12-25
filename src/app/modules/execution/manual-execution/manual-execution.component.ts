import { DatePipe, NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { HUData, TestRun } from '@domain/models/hu-data.model';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { logError } from '@shared/utils/log-error';
import { EmptyStateComponent } from '@ui/widgets/empty-state/empty-state.component';
import { LoaderComponent } from '@ui/widgets/loader/loader.component';
import { RunFormStore } from '../runs/run-form.store';
import { RunSelectionStore } from '../runs/run-selection.store';
import {
  STATUS_OPTIONS,
  huForRun,
  progressPercent,
  runDate,
  shortTimeAgo,
  statusClass,
  statusLabel,
} from '../runs/run.utils';
import { RunsStore } from '../runs/runs.store';
import { PlanPickerStore } from './state/plan-picker.store';

/** Todas las corridas del usuario; desde aquí se crean eligiendo plan, HU y casos. */
@Component({
  selector: 'app-manual-execution',
  imports: [
    BackdropDirective,
    DatePipe,
    NgClass,
    FormsModule,
    ConfirmationModalComponent,
    LoaderComponent,
    EmptyStateComponent,
  ],
  providers: [RunsStore, RunSelectionStore, RunFormStore, PlanPickerStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './manual-execution.component.html',
  styleUrls: [
    './styles/header-filters.scss',
    './styles/runs-table.scss',
    './styles/bulk-pagination-states.scss',
    './styles/create-modal.scss',
    './styles/plan-selector.scss',
    './styles/case-panel.scss',
    './styles/tags-responsive.scss',
    './styles/mobile.scss',
  ],
})
export class ManualExecutionComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  readonly runs = inject(RunsStore);
  readonly selection = inject(RunSelectionStore);
  readonly form = inject(RunFormStore);
  readonly picker = inject(PlanPickerStore);

  /** Corrida que se está abriendo: muestra que carga y evita el doble clic. */
  readonly openingRunId = signal<string | null>(null);
  readonly showTagInput = signal(false);

  protected readonly statusOptions = STATUS_OPTIONS;
  protected readonly predefinedTags = [
    'Regresión',
    'Smoke',
    'Funcional',
    'Integración',
    'UAT',
    'E2E',
    'Sprint',
    'Hotfix',
    'Exploratoria',
  ];
  protected readonly statusLabel = statusLabel;
  protected readonly statusClass = statusClass;
  protected readonly progressPercent = progressPercent;
  protected readonly runDate = runDate;
  protected readonly timeAgo = shortTimeAgo;

  ngOnInit(): void {
    void this.runs.open({ searchIn: (run) => [run.name, run.huTitle, run.testPlanTitle, ...run.tags] });
  }

  openCreateModal(): void {
    this.form.open();
    this.picker.open();
    this.showTagInput.set(false);
  }

  toggleTagInput(): void {
    this.showTagInput.update((shown) => !shown);
    if (!this.showTagInput()) this.form.tagInput.set('');
  }

  confirmTag(event?: Event): void {
    event?.preventDefault();
    this.form.addTag();
    this.showTagInput.set(false);
  }

  async createRun(): Promise<void> {
    const node = this.picker.selectedHu();
    if (!this.form.name().trim() || !node) {
      this.toast.warning('Selecciona un plan/HU y asigna un nombre');
      return;
    }
    await this.form.create(
      {
        hu: node.hu,
        huId: node.dbUuid || node.id,
        testPlanId: node.testPlanId,
        testPlanTitle: node.testPlanTitle,
        includeAllCases: this.form.selectedCaseIds().length === 0,
      },
      { success: 'Ejecución creada exitosamente', error: 'Error al crear la ejecución' },
    );
  }

  async executeRun(run: TestRun): Promise<void> {
    if (this.openingRunId()) return;
    this.openingRunId.set(run.id);
    try {
      // Para crear la ejecución hacen falta los casos de la HU; si ya existe, la pantalla lee ambas a la vez.
      const hu = (!run.executionId && run.huId && (await this.picker.loadHu(run.huId))) || huFromRun(run);
      await this.router.navigate(['/viewer/execute-plan'], {
        state: {
          hu: huForRun(hu, run),
          testPlanId: run.testPlanId || '',
          testPlanTitle: run.testPlanTitle || '',
          testRunId: run.id,
          testRunName: run.name,
          executionId: run.executionId,
          run,
          forceNewExecution: !run.executionId,
          origin: 'manual-execution',
        },
      });
    } catch (error) {
      logError('Error al abrir la ejecución', error);
    } finally {
      this.openingRunId.set(null);
    }
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }
}

/** HU mínima con los datos de la corrida. */
function huFromRun(run: TestRun): HUData {
  return {
    id: run.huId,
    title: run.huTitle,
    sprint: '',
    originalInput: { generationMode: 'text', description: '', acceptanceCriteria: '' },
    detailedTestCases: [],
    isScopeDetailsOpen: false,
    isScenariosDetailsOpen: false,
    editingScope: false,
    editingTestCases: false,
    loadingScope: false,
    errorScope: null,
  };
}
