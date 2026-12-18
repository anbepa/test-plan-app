import { ChangeDetectionStrategy, Component, OnInit, computed, inject } from '@angular/core';
import { AgentChatComponent } from '@shared/components/agent-chat/agent-chat.component';
import { AgentInputComponent } from '@shared/components/agent-chat/agent-input/agent-input.component';
import { ConversationListComponent } from '../conversation-list/conversation-list.component';
import { QaAgentStore } from '../state/qa-agent.store';
import { QA_AGENT_TEXTS, QA_DOMAIN_LABELS } from '../qa-agent.texts';

/** Pantalla del Agente de QA (contenedor): conversaciones a la izquierda y chat a la derecha. */
@Component({
  selector: 'app-qa-agent-page',
  standalone: true,
  imports: [AgentChatComponent, AgentInputComponent, ConversationListComponent],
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

  protected useExample(example: string): void {
    this.store.question.set(example);
  }
}
