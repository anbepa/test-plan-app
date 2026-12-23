import { FocusOnOpenDirective } from '@shared/directives/focus-on-open.directive';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, ElementRef, Input, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ExecutionStep } from '@shared/models/hu-data.model';
import { EvidenceState } from '../state/evidence.state';

/** Evidencias del paso activo: subir, pegar, describir y abrir. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-step-evidence',
  standalone: true,
  imports: [FocusOnOpenDirective, BackdropDirective, FormsModule],
  templateUrl: './step-evidence.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './step-evidence.component.scss'],
})
export class StepEvidenceComponent {
  @Input({ required: true }) vm!: EvidenceState;
  @Input({ required: true }) step!: ExecutionStep;

  /** La pantalla abre los selectores de archivo del panel visible. */
  @ViewChild('fileInput') set fileInput(ref: ElementRef<HTMLInputElement> | undefined) {
    this.vm.fileInput = ref;
  }
  @ViewChild('csvInput') set csvInput(ref: ElementRef<HTMLInputElement> | undefined) {
    this.vm.csvInput = ref;
  }
}
