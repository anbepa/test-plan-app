import { Component, input } from '@angular/core';
import { PlanExecution } from '@domain/models/hu-data.model';
import { CaseListState } from '../state/case-list.state';

/** Pestaña de resumen: avance y métricas de la ejecución. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-summary-tab',
  standalone: true,
  templateUrl: './summary-tab.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './summary-tab.component.scss'],
})
export class SummaryTabComponent {
  readonly vm = input.required<CaseListState>();
  readonly execution = input.required<PlanExecution>();
}
