import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ExecutionStep } from '@domain/models/hu-data.model';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { FocusOnOpenDirective } from '@shared/directives/focus-on-open.directive';
import { EvidenceStore } from '../state/evidence.store';

/** Evidencias del paso activo: subir, pegar, describir y abrir. */
@Component({
  selector: 'app-step-evidence',
  imports: [FocusOnOpenDirective, BackdropDirective, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './step-evidence.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './step-evidence.component.scss'],
})
export class StepEvidenceComponent {
  protected readonly evidence = inject(EvidenceStore);
  readonly step = input.required<ExecutionStep>();
}
