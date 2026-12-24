import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { CaseEditingStore } from '../state/case-editing.store';
import { CaseListStore } from '../state/case-list.store';
import { ExecutionStore } from '../state/execution.store';
import { STATUS_LABEL } from '../state/execution.utils';
import { CaseActionsMenuComponent } from './case-actions-menu.component';
import { StepEvidenceComponent } from './step-evidence.component';

/** Pestaña de casos: tabla de escenarios con sus pasos y paginación. */
@Component({
  selector: 'app-test-cases-tab',
  imports: [ClickBoundaryDirective, NgClass, FormsModule, CaseActionsMenuComponent, StepEvidenceComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './test-cases-tab.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './test-cases-tab.component.scss'],
})
export class TestCasesTabComponent {
  protected readonly exec = inject(ExecutionStore);
  protected readonly list = inject(CaseListStore);
  protected readonly editing = inject(CaseEditingStore);
  protected readonly statusLabel = STATUS_LABEL;
}
