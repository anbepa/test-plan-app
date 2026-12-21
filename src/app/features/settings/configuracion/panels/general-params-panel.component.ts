import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PlanDataState } from '../state/plan-data.state';

/** Panel de parámetros globales: nombre del plan, repositorio y equipo. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-general-params-panel',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './general-params-panel.component.html',
  styleUrls: ['./config-panel.css', './config-table.css', './general-params-panel.component.css'],
})
export class GeneralParamsPanelComponent {
  @Input({ required: true }) vm!: PlanDataState;
}
