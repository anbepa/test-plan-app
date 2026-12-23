import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { renderAgentMarkdown } from '@shared/utils/agent-markdown';
import { AgentChatStats, agentStatsLabel } from '../agent-chat.models';

/**
 * Una burbuja del chat. Las del usuario muestran el texto tal cual; las del agente, el plan,
 * la respuesta en markdown, las estadísticas y las fuentes. Lo extra (propuestas, actividad
 * en curso) entra por contenido proyectado al final de la burbuja.
 */
@Component({
  selector: 'app-agent-message',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './agent-message.component.html',
  styleUrls: ['./agent-message.component.scss'],
})
export class AgentMessageComponent {
  readonly role = input<'user' | 'assistant'>('assistant');
  /** Texto en markdown (respuesta) o plano (pregunta). */
  readonly content = input('');
  /** HTML ya generado (borrador en vivo); si llega, reemplaza a `content`. */
  readonly html = input('');
  readonly plan = input<string[] | undefined>(undefined);
  readonly sources = input<string[] | undefined>(undefined);
  readonly stats = input<AgentChatStats | undefined>(undefined);
  /** Burbuja de la respuesta en curso (más ancha y con región viva). */
  readonly live = input(false);

  protected readonly rendered = computed(
    () => this.html() || (this.content() ? renderAgentMarkdown(this.content()) : ''),
  );
  protected readonly statsText = computed(() => agentStatsLabel(this.stats()));
}
