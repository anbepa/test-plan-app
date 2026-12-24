import { ChangeDetectionStrategy, Component, effect, inject, input, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CopilotModelService } from '@core/ai/copilot-model.service';

/** Modelo de Copilot y su esfuerzo, bajo la caja de texto del chat. Con otro proveedor no hay qué elegir. */
@Component({
  selector: 'app-agent-model-picker',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './agent-model-picker.component.html',
  styleUrls: ['./agent-model-picker.component.scss'],
})
export class AgentModelPickerComponent {
  protected readonly copilot = inject(CopilotModelService);
  /** Mientras responde no se cambia: toda la pregunta la contesta el mismo modelo. */
  readonly disabled = input(false);

  constructor() {
    effect(() => {
      if (this.copilot.active()) untracked(() => void this.copilot.load());
    });
  }
}
