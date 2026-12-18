import { Injectable, computed, inject, isDevMode, signal } from '@angular/core';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import type { QaAgentStreamEvent, QaConversation, QaConversationSummary } from '@core/ai/qa-agent/qa-agent.models';
import type { AgentChatRun, AgentChatTurn } from '@shared/components/agent-chat/agent-chat.models';
import { renderAgentMarkdown } from '@shared/utils/agent-markdown';
import { errorMessage } from '@shared/utils/error-message';
import { ToastService } from '@core/services/toast.service';
import { QA_AGENT_TEXTS } from '../qa-agent.texts';

/** Respuesta en curso (lo que ve el chat mientras el agente trabaja). */
interface LiveRun {
  question: string;
  plan: string[];
  domains: string[];
  activity: string[];
  notes: string[];
  draft: string;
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

  readonly isRunning = computed(() => this.live() !== null);
  readonly activeId = computed(() => this.conversation()?.id ?? null);
  readonly domains = computed(() => this.live()?.domains ?? this.conversation()?.context.domains ?? []);
  readonly turns = computed<AgentChatTurn[]>(() =>
    (this.conversation()?.messages ?? []).map(({ role, content, plan, sources, stats }) => ({
      role,
      content,
      plan,
      sources,
      stats,
    })),
  );
  readonly run = computed<AgentChatRun | null>(() => {
    const live = this.live();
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
    this.conversation.set(null);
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
    if (!question || this.isRunning()) return;
    this.question.set('');
    this.runError.set(null);
    this.live.set({ question, plan: [], domains: [], activity: [QA_AGENT_TEXTS.progress.start], notes: [], draft: '' });
    const abort = new AbortController();
    this.abort = abort;
    try {
      const conversation = this.conversation() ?? (await this.agent.createConversation(question));
      if (!this.conversation()) this.conversation.set(conversation);
      for await (const event of this.agent.ask(question, conversation, abort.signal)) {
        if (abort.signal.aborted) break;
        if (event.type === 'done') await this.finish(conversation, question, event.result);
        else this.onEvent(event);
      }
    } catch (error: unknown) {
      if (!abort.signal.aborted) {
        this.runError.set(`${QA_AGENT_TEXTS.errors.run} ${errorMessage(error) || ''}`.trim());
        this.question.set(question);
        this.logError(error);
      }
    } finally {
      if (this.abort === abort) this.abort = null;
      this.live.set(null);
    }
  }

  /** Detiene la respuesta en curso y devuelve el pedido a la caja de texto. */
  cancel(): void {
    const run = this.live();
    if (!run || !this.abort) return;
    this.abort.abort();
    this.question.set(run.question);
  }

  private onEvent(event: Exclude<QaAgentStreamEvent, { type: 'done' }>): void {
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
    this.conversations.update((list) => [
      { id: updated.id, title: updated.title, updatedAt: updated.updatedAt },
      ...list.filter((c) => c.id !== updated.id),
    ]);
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
