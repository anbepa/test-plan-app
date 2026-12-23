import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PlanDataState } from '../state/plan-data.state';

/** Panel de la matriz de riesgos. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-risk-matrix-panel',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './risk-matrix-panel.component.html',
  styleUrls: ['./config-panel.scss'],
})
export class RiskMatrixPanelComponent {
  @Input({ required: true }) vm!: PlanDataState;
}
