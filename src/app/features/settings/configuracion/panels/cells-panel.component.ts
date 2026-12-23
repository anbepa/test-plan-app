import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PlanDataState } from '../state/plan-data.state';

/** Panel de la lista de células. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-cells-panel',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './cells-panel.component.html',
  styleUrls: ['./config-panel.scss', './config-table.scss'],
})
export class CellsPanelComponent {
  @Input({ required: true }) vm!: PlanDataState;
}
