import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { HUData, TestRun } from '@domain/models/hu-data.model';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { RunSelectionState } from './state/run-selection.state';

import { LoaderComponent } from '@ui/widgets/loader/loader.component';
import { EmptyStateComponent } from '@ui/widgets/empty-state/empty-state.component';
import { logError } from '@shared/utils/log-error';
@Component({
  selector: 'app-manual-execution',
  standalone: true,
  imports: [BackdropDirective, CommonModule, FormsModule, ConfirmationModalComponent, LoaderComponent, EmptyStateComponent],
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
  host: {
    'document:click': 'onDocumentClick()',
  },
})
export class ManualExecutionComponent extends RunSelectionState implements OnInit {
  private router = inject(Router);
  // Navegación a la pantalla de ejecución (feedback de carga)
  navigatingRunId: string | null = null;

  ngOnInit(): void {
    this.loadTestRuns();
  }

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
      logError('Error in executeRun', e);
    } finally {
      this.navigatingRunId = null;
      this.cdr.detectChanges();
    }
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }
}
