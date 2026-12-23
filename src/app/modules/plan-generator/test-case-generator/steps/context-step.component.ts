import { Component, Input } from '@angular/core';
import { NgClass } from '@angular/common';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TechContextViewComponent } from '@shared/components/tech-context-view/tech-context-view.component';
import { FlowStepHeaderComponent } from './flow-step-header.component';
import { CoverageTableComponent } from './coverage-table.component';
import { FlowStepsState } from '../state/flow-steps.state';

/** Paso del contexto técnico: exploración del agente y su resultado. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-context-step',
  standalone: true,
  imports: [
    NgClass,
    FormsModule,
    RouterLink,
    TechContextViewComponent,
    FlowStepHeaderComponent,
    CoverageTableComponent,
  ],
  templateUrl: './context-step.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './context-step.component.scss'],
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class ContextStepComponent {
  @Input({ required: true }) vm!: FlowStepsState;
}
