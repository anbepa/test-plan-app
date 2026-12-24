import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { FlowStepsStore } from '../state/flow-steps.store';
import { GeneratorDom } from '../state/generator-dom';
import { isPatError } from '../state/generator.types';
import { HuFormStore } from '../state/hu-form.store';
import { HuImportStore } from '../state/hu-import.store';
import { StepPanelsStore } from '../state/step-panels.store';
import { showsError } from './field-error';
import { FlowStepHeaderComponent } from './flow-step-header.component';

/** Paso 1: datos de la HU e importación desde Azure DevOps. */
@Component({
  selector: 'app-hu-step',
  imports: [NgClass, FormsModule, RouterLink, FlowStepHeaderComponent],
  templateUrl: './hu-step.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './hu-step.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class HuStepComponent {
  protected readonly form = inject(HuFormStore);
  protected readonly importer = inject(HuImportStore);
  protected readonly flow = inject(FlowStepsStore);
  protected readonly panels = inject(StepPanelsStore);
  protected readonly dom = inject(GeneratorDom);
  protected readonly isPatError = isPatError;
  protected readonly showsError = showsError;
}
