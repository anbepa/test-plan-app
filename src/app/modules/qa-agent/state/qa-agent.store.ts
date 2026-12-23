import { Injectable, computed, inject, isDevMode, signal } from '@angular/core';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import type {
  QaActionOutcome,
  QaAgentPause,
  QaAgentStreamEvent,
  QaApprovalDecision,
  QaConversation,
  QaHandoff,
  QaConversationSummary,
} from '@core/ai/qa-agent/qa-agent.models';
import type { ApprovalChoice } from '../action-approval-card/action-approval-card.component';
import type { AgentChatRun, AgentChatTurn } from '@shared/components/agent-chat/agent-chat.models';
import { renderAgentMarkdown } from '@shared/utils/agent-markdown';
import { errorMessage } from '@shared/utils/error-message';
import { ToastService } from '@core/services/toast.service';
import { QA_AGENT_TEXTS } from '../qa-agent.texts';

/** Turno del chat con las acciones de escritura que se decidieron en él. */
export interface QaChatTurn extends AgentChatTurn {
  actions?: QaActionOutcome[];
}

/** Respuesta en curso (lo que ve el chat mientras el agente trabaja). */
interface LiveRun {
  question: string;
  plan: string[];
  domains: string[];
  activity: string[];
  notes: string[];
  draft: string;
}

const DEEP_KEY = 'qa-agent-deep';

function readDeep(): boolean {
  try {
    return localStorage.getItem(DEEP_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Estado de la pantalla del Agente de QA con signals. Se provee en la página (no es global).
 * El stream del grafo se consume con `for await`; cancelar aborta la ejecución.
 */
@Injectable()
export class QaAgentStore {
  private readonly agent = inject(QaAgentService);
  private readonly toast = inject(ToastService);
  private abort: AbortController | null = null;

  readonly conversations = signal<QaConversationSummary[]>([]);
  readonly conversation = signal<QaConversation | null>(null);
  readonly loadingList = signal(false);
  readonly loadingConversation = signal(false);
  readonly listError = signal<string | null>(null);
  readonly runError = signal<string | null>(null);
  readonly question = signal('');
  private readonly live = signal<LiveRun | null>(null);
  /** Pregunta detenida esperando que el usuario apruebe acciones de escritura. */
  readonly approval = signal<{ pause: QaAgentPause; question: string } | null>(null);
  readonly awaitingApproval = computed(() => this.approval() !== null);
  /** Pantalla preparada por el agente (p. ej. carga de evidencias), para abrirla con un botón. */
  readonly handoff = signal<QaHandoff | null>(null);
  /** Archivos adjuntados en el chat (📎). */
  readonly attachments = this.agent.attachments;
  /** «Profundo»: el modelo razona en todos los pasos (más preciso, más lento). Se recuerda en el navegador. */
  readonly deep = signal(readDeep());

  toggleDeep(): void {
    if (this.isRunning()) return;
    this.deep.update((on) => !on);
    try {
      localStorage.setItem(DEEP_KEY, this.deep() ? '1' : '0');
    } catch {
      /* sin almacenamiento local (modo privado): solo dura esta sesión */
    }
  }

  /** Lee un archivo del equipo en base64 (no se envía al modelo; solo se usa al adjuntarlo en Azure). */
  async attachFile(file: File): Promise<void> {
    try {
      const base64 = await readBase64(file);
      this.agent.attach({ name: file.name, size: file.size, type: file.type, base64 });
    } catch (error: unknown) {
      this.toast.error(errorMessage(error) || QA_AGENT_TEXTS.files.error);
    }
  }

  removeAttachment(name: string): void {
    this.agent.removeAttachment(name);
  }

  readonly isRunning = computed(() => this.live() !== null);
  readonly activeId = computed(() => this.conversation()?.id ?? null);
  readonly domains = computed(() => this.live()?.domains ?? this.conversation()?.context.domains ?? []);
  readonly turns = computed<QaChatTurn[]>(() =>
    (this.conversation()?.messages ?? []).map(({ role, content, plan, sources, stats, actions }) => ({
      role,
      content,
      plan,
      sources,
      stats,
      actions,
    })),
  );
  readonly run = computed<AgentChatRun | null>(() => {
    const live = this.live();
    const pending = this.approval();
    // Mientras espera la aprobación, la pregunta sigue a la vista en el chat.
    if (!live && pending) {
      return {
        question: pending.question,
        plan: [],
        activity: [QA_AGENT_TEXTS.approval.pending],
        notes: [],
        draftHtml: '',
      };
    }
    if (!live) return null;
    return {
      question: live.question,
      plan: live.plan,
      activity: live.activity,
      notes: live.notes.map((text) => ({ text })),
      draftHtml: live.draft ? renderAgentMarkdown(live.draft) : '',
    };
  });

  async loadConversations(): Promise<void> {
    this.loadingList.set(true);
    this.listError.set(null);
    try {
      this.conversations.set(await this.agent.listConversations());
    } catch (error: unknown) {
      this.listError.set(QA_AGENT_TEXTS.errors.list);
      this.logError(error);
    } finally {
      this.loadingList.set(false);
    }
  }

  async openConversation(id: string): Promise<void> {
    if (this.isRunning() || this.activeId() === id) return;
    await this.dropApproval();
    this.handoff.set(null);
    this.loadingConversation.set(true);
    this.runError.set(null);
    try {
      this.conversation.set(await this.agent.openConversation(id));
    } catch (error: unknown) {
      this.toast.error(QA_AGENT_TEXTS.errors.open);
      this.logError(error);
    } finally {
      this.loadingConversation.set(false);
    }
  }

  newConversation(): void {
    if (this.isRunning()) return;
    void this.dropApproval();
    this.conversation.set(null);
    this.handoff.set(null);
    this.agent.clearAttachments();
    this.runError.set(null);
    this.question.set('');
  }

  async deleteConversation(id: string): Promise<void> {
    try {
      await this.agent.deleteConversation(id);
      this.conversations.update((list) => list.filter((c) => c.id !== id));
      if (this.activeId() === id) this.conversation.set(null);
    } catch (error: unknown) {
      this.toast.error(QA_AGENT_TEXTS.errors.delete);
      this.logError(error);
    }
  }

  /** Envía el pedido. Crea la conversación si es la primera pregunta. */
  async send(text = this.question()): Promise<void> {
    const question = text.trim();
    if (!question || this.isRunning() || this.awaitingApproval()) return;
    this.question.set('');
    this.runError.set(null);
    this.handoff.set(null);
    this.live.set({ question, plan: [], domains: [], activity: [QA_AGENT_TEXTS.progress.start], notes: [], draft: '' });
    await this.consume(question, QA_AGENT_TEXTS.errors.run, async (signal) => {
      const conversation = this.conversation() ?? (await this.startConversation(question));
      return { conversation, stream: this.agent.ask(question, conversation, signal, this.deep()) };
    });
  }

  /** Entra a la lista al crearse: si la IA falla, ya está guardada y debe poder abrirse o borrarse. */
  private async startConversation(question: string): Promise<QaConversation> {
    const conversation = await this.agent.createConversation(question);
    this.conversation.set(conversation);
    this.listFirst(conversation);
    return conversation;
  }

  private listFirst({ id, title, updatedAt }: QaConversation): void {
    this.conversations.update((list) => [{ id, title, updatedAt }, ...list.filter((c) => c.id !== id)]);
  }

  /** Decisiones de la tarjeta → se reanuda la pregunta detenida. */
  async decide(choices: ApprovalChoice[]): Promise<void> {
    const pending = this.approval();
    const conversation = this.conversation();
    if (!pending || !conversation || this.isRunning()) return;
    const decisions = choices.map((choice) => this.toDecision(pending.pause, choice));
    this.approval.set(null);
    this.runError.set(null);
    const { question } = pending;
    this.live.set({
      question,
      plan: [],
      domains: [],
      activity: [QA_AGENT_TEXTS.approval.resuming],
      notes: [],
      draft: '',
    });
    await this.consume(question, QA_AGENT_TEXTS.errors.resume, async (signal) => ({
      conversation,
      stream: this.agent.resume(conversation, pending.pause, decisions, signal, this.deep()),
    }));
  }

  /** Detiene la respuesta en curso (o descarta la aprobación pendiente) y devuelve el pedido a la caja. */
  cancel(): void {
    const pending = this.approval();
    if (pending) {
      void this.dropApproval();
      this.question.set(pending.question);
      return;
    }
    const run = this.live();
    if (!run || !this.abort) return;
    this.abort.abort();
    this.question.set(run.question);
  }

  /** Consume el stream del agente: eventos, pausa para aprobar o respuesta final. */
  private async consume(
    question: string,
    errorText: string,
    open: (signal: AbortSignal) => Promise<{ conversation: QaConversation; stream: AsyncIterable<QaAgentStreamEvent> }>,
  ): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    try {
      const { conversation, stream } = await open(abort.signal);
      for await (const event of stream) {
        if (abort.signal.aborted) break;
        if (event.type === 'done') await this.finish(conversation, question, event.result);
        else if (event.type === 'approval') this.approval.set({ pause: event.pause, question });
        else this.onEvent(event);
      }
    } catch (error: unknown) {
      if (!abort.signal.aborted) {
        this.runError.set(`${errorText} ${errorMessage(error) || ''}`.trim());
        this.question.set(question);
        this.logError(error);
      }
    } finally {
      if (this.abort === abort) this.abort = null;
      this.live.set(null);
    }
  }

  private toDecision(pause: QaAgentPause, choice: ApprovalChoice): QaApprovalDecision {
    const action = pause.actions.find((a) => a.id === choice.id)!;
    const editedArgs = choice.edited ? { ...(action.args as Record<string, unknown>), ...choice.edited } : undefined;
    return this.agent.decision(action, choice.approved, { editedArgs, confirmed: choice.confirmed });
  }

  private async dropApproval(): Promise<void> {
    const pending = this.approval();
    if (!pending) return;
    this.approval.set(null);
    try {
      await this.agent.discard(this.conversation(), pending.pause);
    } catch (error: unknown) {
      this.logError(error);
    }
  }

  private onEvent(event: Exclude<QaAgentStreamEvent, { type: 'done' } | { type: 'approval' }>): void {
    if (event.type === 'handoff') {
      this.handoff.set(event.handoff);
      return;
    }
    this.live.update((run) => {
      if (!run) return run;
      switch (event.type) {
        case 'plan':
          return { ...run, plan: event.steps };
        case 'domains':
          return { ...run, domains: event.domains };
        case 'note':
          return { ...run, notes: [...run.notes, event.note] };
        case 'draft':
          return { ...run, draft: event.text };
        case 'action':
          return {
            ...run,
            activity: [
              ...run.activity,
              `${QA_AGENT_TEXTS.outcome[event.outcome.status] ?? event.outcome.status}: ${event.outcome.title}`,
            ].slice(-8),
          };
        default:
          return { ...run, activity: [...run.activity, event.message].slice(-8) };
      }
    });
  }

  private async finish(
    conversation: QaConversation,
    question: string,
    result: Extract<QaAgentStreamEvent, { type: 'done' }>['result'],
  ): Promise<void> {
    const updated = this.agent.applyAnswer(conversation, question, result);
    this.conversation.set(updated);
    this.listFirst(updated);
    try {
      await this.agent.saveConversation(updated);
    } catch (error: unknown) {
      this.toast.error(QA_AGENT_TEXTS.errors.save);
      this.logError(error);
    }
  }

  private logError(error: unknown): void {
    if (isDevMode()) console.error('[QA_AGENT]', error);
  }
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error(QA_AGENT_TEXTS.files.error));
    reader.readAsDataURL(file);
  });
}
