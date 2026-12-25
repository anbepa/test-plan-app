import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { FlowStepsStore } from '../state/flow-steps.store';
import { FlowStepId } from '../state/generator.types';
import { StepPanelsStore } from '../state/step-panels.store';

/** Encabezado de un paso: número o estado, título, resumen, botón Editar/Contraer y aviso. */
@Component({
  selector: 'app-flow-step-header',
  imports: [NgClass],
  templateUrl: './flow-step-header.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './flow-step-header.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FlowStepHeaderComponent {
  protected readonly flow = inject(FlowStepsStore);
  protected readonly panels = inject(StepPanelsStore);

  readonly step = input.required<FlowStepId>();
  /** Para qué sirve el paso (se muestra cuando está abierto). */
  readonly help = input('');

  protected readonly state = computed(() => this.flow.step(this.step()));
  protected readonly isCollapsed = computed(() => this.flow.isCollapsed(this.step()));
}
