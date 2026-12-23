import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { Component, Input } from '@angular/core';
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
  @Input({ required: true }) vm!: CaseEditingState;
  @Input({ required: true }) tc!: TestCaseExecution;
  /** Texto del título en la fila: se edita ahí mismo. */
  @Input({ required: true }) titleSpan!: HTMLElement;
}
