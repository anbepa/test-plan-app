import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, Input } from '@angular/core';
import { NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PlanSyncState } from '../state/plan-sync.state';

/** Compara la ejecución con el plan y aplica los cambios elegidos. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-plan-sync-modal',
  standalone: true,
  imports: [BackdropDirective, NgClass, FormsModule],
  templateUrl: './plan-sync-modal.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss'],
})
export class PlanSyncModalComponent {
  @Input({ required: true }) vm!: PlanSyncState;
}
