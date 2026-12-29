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
import { fileSizeLabel } from '@core/ai/qa-agent/chat-files';
import { QA_MAX_CHAT_FILE_BYTES, QA_MAX_CHAT_FILES } from '@core/ai/qa-agent/qa-agent.service';
import { ToastService } from '@core/services/toast.service';
import { QA_AGENT_TEXTS, QA_DOMAIN_LABELS } from '../qa-agent.texts';

/** Así llama el navegador a toda imagen pegada. */
const PASTED_IMAGE_NAME = 'image.png';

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
    await this.attach(Array.from(input.files ?? []));
    input.value = '';
  }

  /** Captura pegada con Ctrl+V. Al copiar celdas de Excel también viene una imagen: ahí gana el texto. */
  protected async onPaste(event: ClipboardEvent): Promise<void> {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length || event.clipboardData?.getData('text/plain') || this.store.isRunning()) return;
    event.preventDefault();
    for (const file of files) await this.attach([file.name === PASTED_IMAGE_NAME ? this.renamePasted(file) : file]);
  }

  private renamePasted(file: File): File {
    const used = new Set(this.store.attachments().map(({ name }) => name));
    let n = 1;
    while (used.has(QA_AGENT_TEXTS.files.pasted(n))) n++;
    return new File([file], QA_AGENT_TEXTS.files.pasted(n), { type: file.type });
  }

  /** Adjunta los que caben y avisa una sola vez de los que no. */
  private async attach(files: File[]): Promise<void> {
    const tooBig = files.filter((file) => file.size > QA_MAX_CHAT_FILE_BYTES);
    const attached = new Set(this.store.attachments().map(({ name }) => name));
    const valid = files.filter((file) => !tooBig.includes(file));
    const added = valid.filter((file) => !attached.has(file.name));
    const left = added.slice(Math.max(0, QA_MAX_CHAT_FILES - attached.size));
    if (tooBig.length) this.toast.error(QA_AGENT_TEXTS.files.tooBig(tooBig.map(({ name }) => name)));
    if (left.length) this.toast.error(QA_AGENT_TEXTS.files.tooMany(QA_MAX_CHAT_FILES, left.length));
    const unread: string[] = [];
    for (const file of valid.filter((one) => !left.includes(one))) {
      if (!(await this.store.attachFile(file))) unread.push(file.name);
    }
    if (unread.length) this.toast.error(QA_AGENT_TEXTS.files.unread(unread));
  }

  protected readonly sizeLabel = fileSizeLabel;
}
