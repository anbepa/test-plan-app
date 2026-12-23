import { Component, Input, inject } from '@angular/core';
import { NgClass } from '@angular/common';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { MarkdownLitePipe } from '@shared/pipes/markdown-lite.pipe';
import { FlowStepHeaderComponent } from './flow-step-header.component';
import { FlowStepsState } from '../state/flow-steps.state';

/** Paso de criterios de aceptación. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-criteria-step',
  standalone: true,
  imports: [NgClass, FormsModule, MarkdownLitePipe, FlowStepHeaderComponent],
  templateUrl: './criteria-step.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss'],
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class CriteriaStepComponent {
  @Input({ required: true }) vm!: FlowStepsState;
  protected readonly huForm = inject(NgForm);
}
