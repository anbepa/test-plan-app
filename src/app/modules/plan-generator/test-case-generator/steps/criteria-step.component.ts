import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { MarkdownLitePipe } from '@shared/pipes/markdown-lite.pipe';
import { CriteriaStore } from '../state/criteria.store';
import { FlowStepsStore } from '../state/flow-steps.store';
import { GeneratorDom } from '../state/generator-dom';
import { HuFormStore } from '../state/hu-form.store';
import { StepPanelsStore } from '../state/step-panels.store';
import { showsError } from './field-error';
import { FlowStepHeaderComponent } from './flow-step-header.component';

/** Paso de criterios de aceptación. */
@Component({
  selector: 'app-criteria-step',
  imports: [NgClass, FormsModule, MarkdownLitePipe, FlowStepHeaderComponent],
  templateUrl: './criteria-step.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class CriteriaStepComponent {
  protected readonly form = inject(HuFormStore);
  protected readonly criteria = inject(CriteriaStore);
  protected readonly flow = inject(FlowStepsStore);
  protected readonly panels = inject(StepPanelsStore);
  protected readonly dom = inject(GeneratorDom);
  protected readonly showsError = showsError;
}
