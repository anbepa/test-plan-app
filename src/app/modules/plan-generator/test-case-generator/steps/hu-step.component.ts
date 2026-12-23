import { Component, Input, inject } from '@angular/core';
import { NgClass } from '@angular/common';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { FlowStepHeaderComponent } from './flow-step-header.component';
import { HuImportState } from '../state/hu-import.state';

/** Paso 1: datos de la HU e importación desde Azure DevOps. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-hu-step',
  standalone: true,
  imports: [NgClass, FormsModule, RouterLink, FlowStepHeaderComponent],
  templateUrl: './hu-step.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './hu-step.component.scss'],
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class HuStepComponent {
  @Input({ required: true }) vm!: HuImportState;
  protected readonly huForm = inject(NgForm);
}
