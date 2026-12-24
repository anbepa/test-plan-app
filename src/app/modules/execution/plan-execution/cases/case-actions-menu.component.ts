import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { TestCaseExecution } from '@domain/models/hu-data.model';
import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { CaseEditingStore } from '../state/case-editing.store';
import { CaseListStore } from '../state/case-list.store';

/** Menú (⋮) con las acciones de un escenario. */
@Component({
  selector: 'app-case-actions-menu',
  imports: [ClickBoundaryDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './case-actions-menu.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './case-actions-menu.component.scss'],
})
export class CaseActionsMenuComponent {
  protected readonly list = inject(CaseListStore);
  protected readonly editing = inject(CaseEditingStore);
  readonly row = input.required<{ tc: TestCaseExecution; index: number }>();
  /** Texto del título en la fila: se edita ahí mismo. */
  readonly titleSpan = input.required<HTMLElement>();
}
