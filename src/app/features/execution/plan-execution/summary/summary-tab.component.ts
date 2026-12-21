import { Component, Input } from '@angular/core';
import { PlanExecution } from '@shared/models/hu-data.model';
import { CaseListState } from '../state/case-list.state';

/** Pestaña de resumen: avance y métricas de la ejecución. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-summary-tab',
  standalone: true,
  templateUrl: './summary-tab.component.html',
  styleUrls: ['../styles/child-host.css', '../styles/shared.css', './summary-tab.component.css'],
})
export class SummaryTabComponent {
  @Input({ required: true }) vm!: CaseListState;
  @Input({ required: true }) execution!: PlanExecution;
}
