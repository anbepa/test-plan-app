import { Component, Input, input } from '@angular/core';
import { NgClass } from '@angular/common';
import { FlowStepsState } from '../state/flow-steps.state';
import { FlowStep } from '../state/generator.types';

/** Encabezado de un paso: número o estado, título, resumen, botón Editar/Contraer y aviso. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-flow-step-header',
  standalone: true,
  imports: [NgClass],
  templateUrl: './flow-step-header.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './flow-step-header.component.scss'],
})
export class FlowStepHeaderComponent {
  @Input({ required: true }) vm!: FlowStepsState;
  @Input({ required: true }) step!: FlowStep;
  /** Para qué sirve el paso (se muestra cuando está abierto). */
  readonly help = input('');
}
