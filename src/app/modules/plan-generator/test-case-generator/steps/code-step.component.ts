import { Component, Input } from '@angular/core';
import { DatePipe, NgClass, NgTemplateOutlet, SlicePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FlowStepHeaderComponent } from './flow-step-header.component';
import { CodeTargetPickerComponent } from './code-target-picker.component';
import { FlowStepsState } from '../state/flow-steps.state';

/** Paso del código de la HU: cambios encontrados en GitHub y ramas agregadas. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-code-step',
  standalone: true,
  imports: [
    NgClass,
    NgTemplateOutlet,
    DatePipe,
    SlicePipe,
    RouterLink,
    FlowStepHeaderComponent,
    CodeTargetPickerComponent,
  ],
  templateUrl: './code-step.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './code-step.component.scss'],
})
export class CodeStepComponent {
  @Input({ required: true }) vm!: FlowStepsState;
}
