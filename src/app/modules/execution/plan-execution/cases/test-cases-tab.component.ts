import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { Component, Input } from '@angular/core';
import { NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CaseActionsMenuComponent } from './case-actions-menu.component';
import { StepEvidenceComponent } from './step-evidence.component';
import { EvidenceState } from '../state/evidence.state';

/** Pestaña de casos: tabla de escenarios con sus pasos y paginación. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-test-cases-tab',
  standalone: true,
  imports: [ClickBoundaryDirective, NgClass, FormsModule, CaseActionsMenuComponent, StepEvidenceComponent],
  templateUrl: './test-cases-tab.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './test-cases-tab.component.scss'],
})
export class TestCasesTabComponent {
  @Input({ required: true }) vm!: EvidenceState;
}
