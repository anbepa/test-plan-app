import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, OnInit, OnDestroy, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ImageEditorComponent } from '@shared/components/image-editor/image-editor.component';
import { DataEditorComponent } from '@shared/components/data-editor/data-editor.component';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { EvidenceManagerComponent } from '@shared/components/evidence-manager/evidence-manager.component';
import { HUData } from '@domain/models/hu-data.model';

import { TestCasesTabComponent } from './cases/test-cases-tab.component';
import { SummaryTabComponent } from './summary/summary-tab.component';
import { ScenarioDetailsModalComponent } from './modals/scenario-details-modal.component';
import { PlanSyncModalComponent } from './modals/plan-sync-modal.component';
import { SerenityHistoryModalComponent } from './modals/serenity-history-modal.component';
import { ProgressOverlaysComponent } from './modals/progress-overlays.component';
import { PlanSyncState } from './state/plan-sync.state';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-plan-execution',
  standalone: true,
  imports: [
    BackdropDirective,
    CommonModule,
    FormsModule,
    ImageEditorComponent,
    DataEditorComponent,
    ConfirmationModalComponent,
    EvidenceManagerComponent,
    TestCasesTabComponent,
    SummaryTabComponent,
    ScenarioDetailsModalComponent,
    PlanSyncModalComponent,
    SerenityHistoryModalComponent,
    ProgressOverlaysComponent,
  ],
  templateUrl: './plan-execution.component.html',
  styleUrls: ['./styles/shared.scss', './plan-execution.component.scss'],
  host: {
    'document:click': 'onDocumentClickCloseActions()',
    'document:keydown.escape': 'onEscapeCloseActions()',
    'window:resize': 'onViewportChangeCloseActions()',
    'window:scroll': 'onViewportChangeCloseActions()',
  },
})
export class PlanExecutionComponent extends PlanSyncState implements OnInit, OnDestroy {
  private router = inject(Router);

  onDocumentClickCloseActions(): void {
    this.closeActionsMenu();
  }

  onEscapeCloseActions(): void {
    this.closeActionsMenu();
  }

  onViewportChangeCloseActions(): void {
    this.closeActionsMenu();
  }

  // ── New accordion / tab state ──
  activeTab: 'test-cases' | 'summary' = 'test-cases';

  async ngOnInit(): Promise<void> {
    this.isLoading = true;
    try {
      const state = this.router.getCurrentNavigation()?.extras.state || history.state;
      this.evidencePlanId = typeof state?.evidencePlanId === 'string' ? state.evidencePlanId : '';
      const restoredContext = this.restoreExecutionContext();
      const hasExplicitNavigationTarget = !!(state?.testRunId || state?.executionId || state?.hu);

      if (state?.hu || restoredContext) {
        if (state?.hu) {
          this.hu = state.hu as HUData;
          this.testPlanId = state.testPlanId || '';
          this.testPlanTitle = state.testPlanTitle || '';
          this.origin = state.origin || 'test-runs';
          this.testRunId = state.testRunId || '';
        } else if (restoredContext) {
          this.testPlanId = restoredContext.testPlanId;
          this.testPlanTitle = restoredContext.testPlanTitle;
          this.origin = restoredContext.origin || 'test-runs';
          this.testRunId = restoredContext.testRunId || '';
        }

        const forceNew = state?.forceNewExecution === true;

        // Determinación de la ejecución a cargar
        if (forceNew && this.hu) {
          // New test run: create a fresh execution from scratch
          await this.createNewExecution();
          if (this.execution) {
            this.storageService.setActiveExecutionId(this.execution.id);
            // Link execution back to the test run
            if (state?.testRunId) {
              this.linkExecutionToTestRun(state.testRunId, this.execution.id);
            }
            this.reopenOnReload(this.execution.id);
          }
        } else {
          // --- 1. Intentar cargar por executionId explícito de navegación ---
          const navigationExecutionId = typeof state?.executionId === 'string' ? state.executionId : '';
          if (navigationExecutionId) {
            const directExec = await this.storageService.getExecution(navigationExecutionId);
            if (directExec) {
              this.execution = directExec;
              this.storageService.setActiveExecutionId(this.execution.id);
            }
          }

          // --- 2. Si no hay destino explícito, usar executionId del contexto restaurado ---
          if (!this.execution && !hasExplicitNavigationTarget && restoredContext?.executionId) {
            const directExec = await this.storageService.getExecution(restoredContext.executionId);
            if (directExec) {
              this.execution = directExec;
              this.storageService.setActiveExecutionId(this.execution.id);
            }
          }

          // --- 3. Si no se cargó, intentar resolver desde testRunId ---
          if (!this.execution && this.testRunId) {
            let executionIdToLoad = this.testRunId;

            // Si el ID no empieza por 'exec_', asumimos que es un ID de la tabla 'test_runs'
            if (!this.testRunId.startsWith('exec_')) {
              try {
                const linkedExecutionId = await this.testRunRepo.findExecutionId(this.testRunId);
                if (linkedExecutionId) {
                  executionIdToLoad = linkedExecutionId;
                }
              } catch (e) {
                logError('Error al obtener execution_id del test_run', e);
              }
            }

            const directExecution = await this.storageService.getExecution(executionIdToLoad);
            if (directExecution) {
              this.execution = directExecution;
              this.storageService.setActiveExecutionId(this.execution.id);
            }
          }

          // --- 4. Fallback: buscar por HU ID (último recurso) ---
          if (!this.execution) {
            const huId = this.hu?.id || restoredContext?.huId || '';
            const allExecutions = await this.storageService.getExecutionsByHU(huId);

            if (allExecutions.length > 0) {
              const existingExecutions = allExecutions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
              this.execution = existingExecutions[0];
              this.storageService.setActiveExecutionId(this.execution.id);
            }
          }

          // Garantizar que this.hu esté poblado para la reconciliación
          if (this.execution && (!this.hu || !this.hu.detailedTestCases || this.hu.detailedTestCases.length === 0)) {
            this.hu = this.buildHuFromExecution(this.execution);
          }

          // Si aún no hay ejecución, crear una nueva
          if (!this.execution && this.hu) {
            await this.createNewExecution();
          }
        }

        const canRestoreSelectionFromContext =
          !!restoredContext &&
          (!hasExplicitNavigationTarget ||
            (!!this.execution?.id && restoredContext.executionId === this.execution.id) ||
            (!!this.testRunId && restoredContext.testRunId === this.testRunId));

        if (canRestoreSelectionFromContext && restoredContext) {
          this.activeTestCaseIndex = restoredContext.activeTestCaseIndex;
          this.activeStepIndex = restoredContext.activeStepIndex;
        }
        this.normalizeActiveSelection();

        // Skip HU sync when execution was created with a filtered subset of test cases
        if (!forceNew) {
          // AWAIT para evitar condición de carrera con el debounce de saveExecution
          await this.applyLatestHuSnapshot();
        }

        // Registrar timestamp DESPUÉS de cargar para que subscribeToHuUpdates
        // ignore el emit inmediato del BehaviorSubject (que es la versión stale de hu-scenarios)
        this.componentLoadedAt = Date.now();
        if (!forceNew) {
          this.subscribeToHuUpdates();
        }

        this.persistExecutionContext();

        await this.updateStats();
        // Show UI immediately — images load progressively in background
        this.isLoading = false;
        this.cdr.markForCheck();

        // Lazy load: build storage index once, then load only current step images
        this.storageService.buildStorageIndex().then(() => this.hydrateCurrentStep());
      } else {
        this.toastService.warning('No se encontró la HU seleccionada');
        this.goBack();
      }
    } catch (error) {
      logError('Error en ngOnInit', error);
      this.isLoading = false;
      this.toastService.error('Error al cargar la ejecución');
    }
  }

  /** Recargar la página debe abrir la ejecución recién creada, no crear otra vacía en su lugar. */
  private reopenOnReload(executionId: string): void {
    if (history.state?.forceNewExecution !== true) return;
    history.replaceState({ ...history.state, forceNewExecution: false, executionId }, '');
  }

  ngOnDestroy(): void {
    this.huSyncSubscription?.unsubscribe();
    this.stopSerenityHistoryPolling();
  }

  goBack(): void {
    this.persistExecutionContext();

    if (this.origin === 'manual-execution') {
      this.router.navigate(['/manual-execution']);
    } else {
      this.router.navigate(['/viewer/test-runs'], {
        state: {
          hu: this.hu,
          testPlanId: this.testPlanId,
          testPlanTitle: this.testPlanTitle,
        },
      });
    }
  }
}
