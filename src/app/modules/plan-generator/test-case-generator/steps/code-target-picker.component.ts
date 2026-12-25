import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ControlContainer, FormsModule, NgForm } from '@angular/forms';
import { BranchPickerStore } from '../state/branch-picker.store';
import { CodeExplorerStore } from '../state/code-explorer.store';
import { ExtraBranchesStore } from '../state/extra-branches.store';
import { HuChangesStore } from '../state/hu-changes.store';
import { StepPanelsStore } from '../state/step-panels.store';

/** Selectores de organización, repositorio, rama y rama base. */
@Component({
  selector: 'app-code-target-picker',
  imports: [FormsModule],
  templateUrl: './code-target-picker.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './code-target-picker.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Los campos se registran en el formulario de la pantalla.
  viewProviders: [{ provide: ControlContainer, useExisting: NgForm }],
})
export class CodeTargetPickerComponent {
  protected readonly picker = inject(BranchPickerStore);
  protected readonly extras = inject(ExtraBranchesStore);
  protected readonly changes = inject(HuChangesStore);
  protected readonly explorer = inject(CodeExplorerStore);
  protected readonly panels = inject(StepPanelsStore);
}
