import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PromptList } from '../state/prompt-list';

/** Panel de los prompts de un agente. El estado vive en la pantalla (`list`). */
@Component({
  selector: 'app-prompts-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './prompts-panel.component.html',
  styleUrls: ['./config-panel.scss', './prompts-panel.component.scss'],
})
export class PromptsPanelComponent {
  readonly list = input.required<PromptList>();
  /** Pantalla donde está el chat. */
  readonly place = input.required<string>();
}
