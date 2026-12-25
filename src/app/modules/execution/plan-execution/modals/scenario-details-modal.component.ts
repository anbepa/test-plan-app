import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { CaseEditingStore } from '../state/case-editing.store';

/** Detalle del escenario: título, datos y resultado esperado. */
@Component({
  selector: 'app-scenario-details-modal',
  imports: [BackdropDirective, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './scenario-details-modal.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss'],
})
export class ScenarioDetailsModalComponent {
  protected readonly editing = inject(CaseEditingStore);
}
