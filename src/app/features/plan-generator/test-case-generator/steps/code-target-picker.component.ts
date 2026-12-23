import { Component, Input } from '@angular/core';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { CodeContextState } from '../state/code-context.state';

/** Selectores de organización, repositorio, rama y rama base. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-code-target-picker',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './code-target-picker.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './code-target-picker.component.scss'],
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class CodeTargetPickerComponent {
  @Input({ required: true }) vm!: CodeContextState;
}
