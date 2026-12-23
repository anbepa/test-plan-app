import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { Component, input } from '@angular/core';
import { TestCaseExecution } from '@shared/models/hu-data.model';
import { CaseEditingState } from '../state/case-editing.state';

/** Menú (⋮) con las acciones de un escenario. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-case-actions-menu',
  imports: [ClickBoundaryDirective],
  standalone: true,
  templateUrl: './case-actions-menu.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './case-actions-menu.component.scss'],
})
export class CaseActionsMenuComponent {
  readonly vm = input.required<CaseEditingState>();
  readonly tc = input.required<TestCaseExecution>();
  /** Texto del título en la fila: se edita ahí mismo. */
  readonly titleSpan = input.required<HTMLElement>();
}
