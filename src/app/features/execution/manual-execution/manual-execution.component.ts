import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, OnInit, HostListener, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { HUData, TestRun } from '@shared/models/hu-data.model';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { SerenityReportService, SerenityReportState } from '@core/export/serenity-report.service';
import { errorMessage } from '@shared/utils/error-message';
import { RunSelectionState } from './state/run-selection.state';

@Component({
  selector: 'app-manual-execution',
  standalone: true,
  imports: [BackdropDirective, CommonModule, FormsModule, ConfirmationModalComponent],
  templateUrl: './manual-execution.component.html',
  styleUrls: [
    './styles/header-filters.css',
    './styles/runs-table.css',
    './styles/bulk-pagination-states.css',
    './styles/create-modal.css',
    './styles/plan-selector.css',
    './styles/case-panel.css',
    './styles/tags-responsive.css',
    './styles/mobile.css',
  ],
})
export class ManualExecutionComponent extends RunSelectionState implements OnInit {
  private router = inject(Router);
  private serenityReportService = inject(SerenityReportService);
  // Navegación a la pantalla de ejecución (feedback de carga)
  navigatingRunId: string | null = null;
  // Serenity report export
  exportingRunId: string | null = null;
  generatingReportFor: Set<string> = new Set();
  serenityReportState: SerenityReportState | null = null;
  private serenityStateCheckInterval: any = null;

  ngOnInit(): void {
    this.loadTestRuns();
  }

  @HostListener('document:click')
  onDocumentClick(): void {}

  // ── Actions ──

  async executeRun(run: TestRun): Promise<void> {
    // Evitar dobles clics mientras se prepara la navegación
    if (this.navigatingRunId) return;
    this.navigatingRunId = run.id;

    try {
      // Se carga solo la HU de esta corrida, con sus casos (antes se cargaba el
      // árbol completo de planes y la HU solía venir sin casos, por lo que la
      // selección de casos de la corrida no se aplicaba).
      let huForExecution: HUData | null = null;
      if (run.huId) {
        const fullHuDb = await this.databaseService.getUserStoryWithTestCases(run.huId);
        if (fullHuDb) {
          // getUserStoryWithTestCases ya devuelve casos y pasos ordenados.
          huForExecution = this.mapperService.mapDbTestPlanToHUList({ user_stories: [fullHuDb] })[0] || null;
        }
      }

      if (!huForExecution) {
        // Build a minimal HU — plan-execution will reconstruct from stored execution
        huForExecution = {
          id: run.huId,
          title: run.huTitle,
          sprint: '',
          originalInput: { generationMode: 'text' as const, description: '', acceptanceCriteria: '' },
          detailedTestCases: [],
          isScopeDetailsOpen: false,
          isScenariosDetailsOpen: false,
          editingScope: false,
          editingTestCases: false,
          loadingScope: false,
          errorScope: null,
        };
      }

      if (!run.includeAllTestCases && run.selectedTestCaseIds.length > 0 && huForExecution.detailedTestCases) {
        const selectedIds = new Set(run.selectedTestCaseIds);
        const filteredCases = huForExecution.detailedTestCases.filter((tc) => {
          const id = tc.dbId || tc.title;
          return selectedIds.has(id);
        });
        huForExecution = { ...huForExecution, detailedTestCases: filteredCases };
      }

      await this.router.navigate(['/viewer/execute-plan'], {
        state: {
          hu: huForExecution,
          testPlanId: run.testPlanId || '',
          testPlanTitle: run.testPlanTitle || '',
          testRunId: run.id,
          testRunName: run.name,
          forceNewExecution: !run.executionId,
          origin: 'manual-execution',
        },
      });
    } catch (e) {
      console.error('Error in executeRun:', e);
    } finally {
      this.navigatingRunId = null;
      this.cdr.detectChanges();
    }
  }

  // ── Serenity Report Export ──

  canDownloadReport(run: TestRun): boolean {
    return !!run.executionId && (run.status === 'Completed' || run.status === 'Failed' || run.completedTestCases > 0);
  }

  isGeneratingReport(runId: string): boolean {
    return this.generatingReportFor.has(runId);
  }

  async downloadSerenityReport(run: TestRun): Promise<void> {
    if (this.generatingReportFor.has(run.id)) return;
    if (!run.executionId) {
      this.toastService.warning('Ejecuta esta prueba y carga evidencias antes de generar el reporte.');
      return;
    }

    this.generatingReportFor.add(run.id);
    this.serenityReportState = { phase: 'hydrating', statusMessage: 'Iniciando...' };
    this.cdr.detectChanges();

    // Monitorear el estado del servicio cada 300ms para feedback en tiempo real
    this.serenityStateCheckInterval = setInterval(() => {
      const state = this.serenityReportService.state;
      this.serenityReportState = { ...state };
      this.cdr.detectChanges();
    }, 300);

    try {
      await this.serenityReportService.generateReport(run);

      const doneInterval = setInterval(() => {
        if (!this.serenityStateCheckInterval) {
          clearInterval(doneInterval);
          return;
        }
        const state = this.serenityReportService.state;
        this.serenityReportState = { ...state };
        this.cdr.detectChanges();

        if (state.phase === 'done') {
          clearInterval(doneInterval);
          this.clearSerenityState();
          this.generatingReportFor.delete(run.id);
          this.toastService.success('Reporte Serenity descargado');
          this.cdr.detectChanges();
        }
        if (state.phase === 'error') {
          clearInterval(doneInterval);
          this.clearSerenityState();
          this.generatingReportFor.delete(run.id);
          this.toastService.error(state.error || 'Error al generar reporte Serenity');
          this.cdr.detectChanges();
        }
      }, 500);

      setTimeout(() => {
        clearInterval(doneInterval);
        if (this.generatingReportFor.has(run.id)) {
          this.clearSerenityState();
          this.generatingReportFor.delete(run.id);
          this.serenityReportService.stopPolling();
          this.toastService.warning('Timeout: el reporte esta tardando demasiado');
          this.cdr.detectChanges();
        }
      }, 600000);
    } catch (err) {
      this.clearSerenityState();
      this.generatingReportFor.delete(run.id);
      this.toastService.error(errorMessage(err) || 'Error al iniciar reporte Serenity');
      this.cdr.detectChanges();
    }
  }

  private clearSerenityState(): void {
    if (this.serenityStateCheckInterval) {
      clearInterval(this.serenityStateCheckInterval);
      this.serenityStateCheckInterval = null;
    }
    this.serenityReportState = null;
  }

  get serenityStatusMessage(): string {
    return this.serenityReportState?.statusMessage || this.serenityReportState?.error || '';
  }

  get serenityProgressPercent(): number {
    return this.serenityReportState?.hydrateProgress?.percentage ?? 0;
  }

  get showSerenityProgress(): boolean {
    const phase = this.serenityReportState?.phase;
    return (
      phase === 'hydrating' ||
      phase === 'building' ||
      phase === 'dispatching' ||
      phase === 'polling' ||
      phase === 'downloading'
    );
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }
}
