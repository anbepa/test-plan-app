import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import type { QaConversationSummary } from '@core/ai/qa-agent/qa-agent.models';
import { QA_AGENT_TEXTS } from '../qa-agent.texts';

/** Lista de conversaciones (presentacional): elegir, crear y eliminar con confirmación. */
@Component({
  selector: 'app-conversation-list',
  standalone: true,
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './conversation-list.component.html',
  styleUrls: ['./conversation-list.component.scss'],
})
export class ConversationListComponent {
  readonly conversations = input.required<readonly QaConversationSummary[]>();
  readonly activeId = input<string | null>(null);
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  readonly disabled = input(false);

  readonly selected = output<string>();
  readonly created = output<void>();
  readonly deleted = output<string>();

  protected readonly texts = QA_AGENT_TEXTS;
  /** Conversación que espera la confirmación de borrado. */
  protected readonly confirming = signal<string | null>(null);

  protected askDelete(id: string): void {
    this.confirming.set(id);
  }

  protected confirmDelete(id: string): void {
    this.confirming.set(null);
    this.deleted.emit(id);
  }

  protected cancelDelete(): void {
    this.confirming.set(null);
  }
}
