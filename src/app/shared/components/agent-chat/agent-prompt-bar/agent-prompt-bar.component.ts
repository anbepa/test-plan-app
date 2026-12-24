import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AgentPrompt } from '@domain/models/agent-prompts/agent-prompt.model';

/** Prompts frecuentes sobre la caja de texto: al tocar uno llena la pregunta, no la envía. */
@Component({
  selector: 'app-agent-prompt-bar',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './agent-prompt-bar.component.html',
  styleUrl: './agent-prompt-bar.component.scss',
})
export class AgentPromptBarComponent {
  readonly prompts = input.required<readonly AgentPrompt[]>();
  /** Sección de Configuración donde se editan. */
  readonly section = input.required<string>();
  readonly disabled = input(false);
  readonly picked = output<AgentPrompt>();
}
