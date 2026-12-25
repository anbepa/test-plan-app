import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TechContextViewComponent } from '@shared/components/tech-context-view/tech-context-view.component';
import { CodeExplorerStore } from '../state/code-explorer.store';
import { CodeTargetStore } from '../state/code-target.store';
import { FlowStepsStore } from '../state/flow-steps.store';
import { GeneratorDom } from '../state/generator-dom';
import { isPatError } from '../state/generator.types';
import { HuFormStore } from '../state/hu-form.store';
import { TechContextStore } from '../state/tech-context.store';
import { CoverageTableComponent } from './coverage-table.component';
import { FlowStepHeaderComponent } from './flow-step-header.component';

/** Paso del contexto técnico: exploración del agente y su resultado. */
@Component({
  selector: 'app-context-step',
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
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class ContextStepComponent {
  protected readonly form = inject(HuFormStore);
  protected readonly target = inject(CodeTargetStore);
  protected readonly context = inject(TechContextStore);
  protected readonly explorer = inject(CodeExplorerStore);
  protected readonly flow = inject(FlowStepsStore);
  protected readonly dom = inject(GeneratorDom);
  protected readonly isPatError = isPatError;
  /** Pasos del agente desplegados (la tabla de cobertura es lo principal). */
  protected readonly showsLog = signal(false);
}
