import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HuPromptsState } from '../state/hu-prompts.state';

/** Panel de los prompts del agente de la HU. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-hu-prompts-panel',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './hu-prompts-panel.component.html',
  styleUrls: ['./config-panel.scss', './hu-prompts-panel.component.scss'],
})
export class HuPromptsPanelComponent {
  @Input({ required: true }) vm!: HuPromptsState;
}
