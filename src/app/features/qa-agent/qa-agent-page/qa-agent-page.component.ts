import { ChangeDetectionStrategy, Component, OnInit, computed, inject } from '@angular/core';
import { AgentChatComponent } from '@shared/components/agent-chat/agent-chat.component';
import { AgentInputComponent } from '@shared/components/agent-chat/agent-input/agent-input.component';
import { ConversationListComponent } from '../conversation-list/conversation-list.component';
import { ActionApprovalCardComponent } from '../action-approval-card/action-approval-card.component';
import { QaAgentStore, type QaChatTurn } from '../state/qa-agent.store';
import type { AgentChatTurn } from '@shared/components/agent-chat/agent-chat.models';
import type { QaActionOutcome } from '@core/ai/qa-agent/qa-agent.models';
import { QA_AGENT_TEXTS, QA_DOMAIN_LABELS } from '../qa-agent.texts';

/** Pantalla del Agente de QA (contenedor): conversaciones a la izquierda y chat a la derecha. */
@Component({
  selector: 'app-qa-agent-page',
  standalone: true,
  imports: [AgentChatComponent, AgentInputComponent, ConversationListComponent, ActionApprovalCardComponent],
  providers: [QaAgentStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './qa-agent-page.component.html',
  styleUrls: ['./qa-agent-page.component.css'],
})
export class QaAgentPageComponent implements OnInit {
  protected readonly store = inject(QaAgentStore);
  protected readonly texts = QA_AGENT_TEXTS;
  protected readonly domainLabels = computed(() =>
    this.store.domains().map((domain) => QA_DOMAIN_LABELS[domain] ?? domain),
  );
  protected readonly loadingText = computed(() =>
    this.store.loadingConversation() ? QA_AGENT_TEXTS.loadingConversation : null,
  );
  protected readonly errors = computed(() => [this.store.runError()]);
  protected readonly diagramPrefix = computed(() => `diagrama-qa-${this.store.activeId() ?? 'nueva'}`);

  ngOnInit(): void {
    void this.store.loadConversations();
  }

  /** Acciones de escritura de un turno guardado (para mostrarlas bajo la respuesta). */
  protected turnActions(turn: AgentChatTurn): QaActionOutcome[] {
    return (turn as QaChatTurn).actions ?? [];
  }

  protected useExample(example: string): void {
    this.store.question.set(example);
  }
}
