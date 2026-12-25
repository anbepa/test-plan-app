import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AgentChatComponent } from '@shared/components/agent-chat/agent-chat.component';
import { AgentInputComponent, isTouchDevice } from '@shared/components/agent-chat/agent-input/agent-input.component';
import { AgentModelPickerComponent } from '@shared/components/agent-chat/agent-model-picker/agent-model-picker.component';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { ConversationListComponent } from '../conversation-list/conversation-list.component';
import { ActionApprovalCardComponent } from '../action-approval-card/action-approval-card.component';
import { QaAgentStore, type QaChatTurn } from '../state/qa-agent.store';
import type { AgentChatTurn } from '@shared/components/agent-chat/agent-chat.models';
import type { QaActionOutcome, QaHandoff } from '@core/ai/qa-agent/qa-agent.models';
import { QaAgentPromptsService } from '@core/ai/qa-agent/qa-agent-prompts.service';
import { QA_MAX_CHAT_FILE_BYTES } from '@core/ai/qa-agent/qa-agent.service';
import { ToastService } from '@core/services/toast.service';
import { QA_AGENT_TEXTS, QA_DOMAIN_LABELS } from '../qa-agent.texts';

/** Pantalla del Agente de QA (contenedor): conversaciones a la izquierda y chat a la derecha. */
@Component({
  selector: 'app-qa-agent-page',
  imports: [
    AgentChatComponent,
    AgentInputComponent,
    AgentModelPickerComponent,
    ConversationListComponent,
    ActionApprovalCardComponent,
    BackdropDirective,
  ],
  providers: [QaAgentStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:beforeunload)': 'warnBeforeLeaving($event)' },
  templateUrl: './qa-agent-page.component.html',
  styleUrls: ['./qa-agent-page.component.scss'],
})
export class QaAgentPageComponent implements OnInit {
  protected readonly store = inject(QaAgentStore);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly promptsService = inject(QaAgentPromptsService);
  protected readonly texts = QA_AGENT_TEXTS;
  protected readonly placeholder = isTouchDevice() ? QA_AGENT_TEXTS.placeholderTouch : QA_AGENT_TEXTS.placeholder;
  protected readonly prompts = toSignal(this.promptsService.prompts$, { initialValue: [] });
  protected readonly domainLabels = computed(() =>
    this.store.domains().map((domain) => QA_DOMAIN_LABELS[domain] ?? domain),
  );
  protected readonly loadingText = computed(() =>
    this.store.loadingConversation() ? QA_AGENT_TEXTS.loadingConversation : null,
  );
  protected readonly errors = computed(() => [this.store.runError()]);
  /** En celular la lista de conversaciones va plegada; en computador siempre se ve (CSS). */
  protected readonly listOpen = signal(false);
  protected readonly diagramPrefix = computed(() => `diagrama-qa-${this.store.activeId() ?? 'nueva'}`);

  ngOnInit(): void {
    void this.store.loadConversations();
    void this.promptsService.load();
  }

  /** Al recargar o cerrar se pierde la respuesta en curso o la tarjeta de aprobación: el navegador pregunta antes. */
  protected warnBeforeLeaving(event: BeforeUnloadEvent): void {
    if (this.store.isRunning() || this.store.awaitingApproval()) event.preventDefault();
  }

  protected openConversation(id: string): void {
    this.listOpen.set(false);
    void this.store.openConversation(id);
  }

  protected newConversation(): void {
    this.listOpen.set(false);
    this.store.newConversation();
  }

  /** Acciones de escritura de un turno guardado (para mostrarlas bajo la respuesta). */
  protected turnActions(turn: AgentChatTurn): QaActionOutcome[] {
    return (turn as QaChatTurn).actions ?? [];
  }

  protected openHandoff(handoff: QaHandoff): void {
    void this.router.navigate([handoff.url], { state: handoff.state });
  }

  protected async onFiles(input: HTMLInputElement): Promise<void> {
    for (const file of Array.from(input.files ?? [])) {
      if (file.size > QA_MAX_CHAT_FILE_BYTES) this.toast.error(QA_AGENT_TEXTS.files.tooBig(file.name));
      else await this.store.attachFile(file);
    }
    input.value = '';
  }

  protected sizeLabel(size: number): string {
    return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
  }
}
