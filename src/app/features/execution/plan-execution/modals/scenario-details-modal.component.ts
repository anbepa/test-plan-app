import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CaseEditingState } from '../state/case-editing.state';

/** Detalle del escenario: título, datos y resultado esperado. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-scenario-details-modal',
  standalone: true,
  imports: [BackdropDirective, FormsModule],
  templateUrl: './scenario-details-modal.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss'],
})
export class ScenarioDetailsModalComponent {
  @Input({ required: true }) vm!: CaseEditingState;
}
