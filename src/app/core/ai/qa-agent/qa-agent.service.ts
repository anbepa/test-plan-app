import { Injectable, inject } from '@angular/core';
import { CodeExplorerAgentService } from '../code-explorer-agent.service';
import { CodeAgentRunner, type ChatMessage, type CodeSession } from '../code-agent-runner';
import type { HuCodeAccess } from '../hu-agent-runner';
import { QaAgentRepository, QA_MAX_STORED_TURNS } from '@core/database/repositories/qa-agent.repository';
import { AzureTestPlansService } from '@core/integrations/azure-test-plans.service';
import { QaPlanReaderService } from '@core/plan/qa-plan-reader.service';
import type { CodeAgentEvent, CodeExplorationInput } from '@shared/models/code-agent.model';
import { errorMessage } from '@shared/utils/error-message';
import type {
  QaAgentAnswer,
  QaAgentEvent,
  QaAgentGateway,
  QaAgentStreamEvent,
  QaConversation,
  QaConversationSummary,
} from './qa-agent.models';

/**
 * Puente del Agente de QA: conversaciones (repositorio), proveedor de IA activo, lecturas de
 * Azure y de planes, y acceso al código. El grafo (LangGraph) se carga bajo demanda.
 */
@Injectable({ providedIn: 'root' })
export class QaAgentService {
  private readonly repository = inject(QaAgentRepository);
  private readonly codeAgent = inject(CodeExplorerAgentService);
  private readonly azure = inject(AzureTestPlansService);
  private readonly plans = inject(QaPlanReaderService);

  /** Se puede apagar (p. ej. en pruebas) para usar siempre la llamada normal. */
  streaming = typeof fetch === 'function' && typeof TextDecoder !== 'undefined';

  listConversations(): Promise<QaConversationSummary[]> {
    return this.repository.list();
  }

  openConversation(id: string): Promise<QaConversation | null> {
    return this.repository.get(id);
  }

  createConversation(title: string): Promise<QaConversation> {
    return this.repository.create(title);
  }

  saveConversation(conversation: QaConversation): Promise<void> {
    return this.repository.save(conversation);
  }

  deleteConversation(id: string): Promise<void> {
    return this.repository.remove(id);
  }

  /** Une el turno respondido a la conversación (para mostrar y guardar). */
  applyAnswer(conversation: QaConversation, question: string, result: QaAgentAnswer): QaConversation {
    const at = new Date().toISOString();
    return {
      ...conversation,
      updatedAt: at,
      context: result.context,
      messages: [
        ...conversation.messages,
        { role: 'user' as const, content: question, at },
        {
          role: 'assistant' as const,
          content: result.answer,
          at,
          plan: result.plan,
          sources: result.sources,
          stats: result.stats,
        },
      ].slice(-QA_MAX_STORED_TURNS),
    };
  }

  /** Responde un pedido: eventos del grafo y, al final, `done` con el resultado. */
  async *ask(question: string, conversation: QaConversation, signal: AbortSignal): AsyncGenerator<QaAgentStreamEvent> {
    const queue: QaAgentEvent[] = [];
    let wake: (() => void) | null = null;
    const push = (event: QaAgentEvent) => {
      queue.push(event);
      wake?.();
    };
    const providerId = this.codeAgent.agentProviderId();
    const gateway: QaAgentGateway = {
      llm: (messages, options) => this.callLlm(providerId, messages, options),
      openCode: (workItemId) => this.openCode(workItemId, providerId, push),
      tools: { azure: this.azure, plans: this.plans },
    };
    let finished = false;
    const run = import('./qa-agent-graph')
      .then(({ runQaAgentGraph }) =>
        runQaAgentGraph(gateway, question, conversation, { emit: push, isCancelled: () => signal.aborted }),
      )
      .finally(() => {
        finished = true;
        wake?.();
      });
    run.catch(() => undefined); // el error se relanza abajo, al esperar `run`
    while (!finished || queue.length) {
      if (!queue.length) await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
      while (queue.length) yield queue.shift()!;
    }
    const result = await run;
    if (result && !signal.aborted) yield { type: 'done', result };
  }

  private async openCode(
    workItemId: number,
    providerId: string,
    emit: (event: QaAgentEvent) => void,
  ): Promise<HuCodeAccess> {
    const input: CodeExplorationInput = {
      target: null,
      workItemId,
      mode: 'code' as CodeExplorationInput['mode'],
      description: '',
      acceptanceCriteria: '',
      userRequest: '',
    };
    const codeEmit = (event: CodeAgentEvent) => {
      if (event.type === 'tool') emit({ type: 'tool', message: event.message });
      else if (event.message) emit({ type: 'progress', message: event.message });
    };
    const runner = new CodeAgentRunner(this.codeAgent.createGateway(input, codeEmit, providerId));
    runner.searchOptions = { thorough: true, maxFiles: 900, fallbackToApp: true, maxAppSearches: 8 };
    const session: CodeSession = await runner.openSession(input, codeEmit);
    const filesReviewed = new Set<string>();
    return {
      label: session.repoLabel,
      runTool: (name, args) => runner.runTool(session, name, args, filesReviewed, codeEmit),
    };
  }

  /** Streaming si el proveedor lo permite; si falla, la llamada normal (con reintentos). */
  private async callLlm(
    providerId: string,
    messages: ChatMessage[],
    options: { tools: unknown[]; forceTool?: string; onText?: (text: string) => void },
  ) {
    if (options.onText && this.streaming) {
      try {
        return await this.codeAgent.streamAgentLlm(
          providerId,
          messages,
          options.tools,
          options.forceTool,
          {},
          options.onText,
        );
      } catch (error) {
        console.warn('[QA_AGENT] Streaming no disponible, se usa la llamada normal:', errorMessage(error) || error);
        options.onText('');
      }
    }
    return this.codeAgent.callAgentLlm(providerId, messages, options.tools, options.forceTool, {});
  }
}
