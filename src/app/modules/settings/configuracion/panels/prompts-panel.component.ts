import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PromptListState } from '../state/prompt-list.state';

/** Panel de los prompts de un agente. El estado vive en la pantalla (`list`). */
@Component({
  selector: 'app-prompts-panel',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './prompts-panel.component.html',
  styleUrls: ['./config-panel.scss', './prompts-panel.component.scss'],
})
export class PromptsPanelComponent {
  @Input({ required: true }) list!: PromptListState;
  /** Pantalla donde está el chat. */
  @Input({ required: true }) place!: string;
}
