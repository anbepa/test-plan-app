import { describeChanges, type ChangesFilter } from '../code-agent-changes';
import { QaScenarioWorkbenchService } from '@domain/usecases/plan/qa-scenario-workbench.service';
import { Injectable, inject, signal } from '@angular/core';
import { QaExecutionDeskService } from '@domain/usecases/execution/qa-execution-desk.service';
import { QaPlanDeskService } from '@domain/usecases/plan/qa-plan-desk.service';
import { CodeExplorerAgentService, isCopilotTimeout } from '../code-explorer-agent.service';
import { CodeAgentRunner, type ChatMessage, type CodeSession } from '../code-agent-runner';
import type { AutoChoice } from '../code-agent-types';
import type { HuCodeAccess } from '../hu-agent-runner';
import {
  QaAgentConversationGateway,
  QA_MAX_STORED_TURNS,
} from '@domain/models/qa-agent-conversation/gateway/qa-agent-conversation.gateway';
import { AzureTestPlansService } from '@infrastructure/driven-adapters/integrations/azure-test-plans.service';
import { QaPlanReaderService } from '@domain/usecases/plan/qa-plan-reader.service';
import type { AzureRepository, CodeAgentEvent, CodeExplorationInput } from '@domain/models/code-agent.model';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { firstValueFrom } from 'rxjs';
import { cleanRepoName, describeCommits, pickRepo } from './code-repo';
import { errorMessage } from '@shared/utils/error-message';
import { hashArgs } from '../agent-kit/approval';
import type { QaRunOutcome } from './qa-agent-graph';
import { isQuotaError } from '../ai-quota';
import type {
  QaAgentAnswer,
  QaAgentEvent,
  QaAgentGateway,
  QaAgentPause,
  QaAgentStreamEvent,
  QaApprovalDecision,
  QaChatFile,
  QaConversation,
  QaConversationSummary,
  QaPendingAction,
} from './qa-agent.models';
import { ALL_REPOS } from './tools/code.tools';
import { logWarning } from '@shared/utils/log-error';

/**
 * Puente del Agente de QA: conversaciones (repositorio), proveedor de IA activo, lecturas de
 * Azure y de planes, y acceso al código. El grafo (LangGraph) se carga bajo demanda.
 */
@Injectable()
export class QaAgentService {
  private readonly repository = inject(QaAgentConversationGateway);
  private readonly codeAgent = inject(CodeExplorerAgentService);
  private readonly codeRepos = inject(AzureReposService);
  private readonly azure = inject(AzureTestPlansService);
  private readonly plans = inject(QaPlanReaderService);
  private readonly scenarios = inject(QaScenarioWorkbenchService);
  private readonly planDesk = inject(QaPlanDeskService);
  private readonly execution = inject(QaExecutionDeskService);

  /** Archivos adjuntados en el chat (📎). Solo viven en el navegador; el modelo ve nombre, tipo y tamaño. */
  readonly attachments = signal<readonly QaChatFile[]>([]);

  attach(file: QaChatFile): void {
    if (file.size > QA_MAX_CHAT_FILE_BYTES) throw new Error(`«${file.name}» supera los 3 MB.`);
    this.attachments.update((list) => [...list.filter((f) => f.name !== file.name), file].slice(-QA_MAX_CHAT_FILES));
  }

  removeAttachment(name: string): void {
    this.attachments.update((list) => list.filter((f) => f.name !== name));
  }

  clearAttachments(): void {
    this.attachments.set([]);
  }

  /** Se puede apagar (p. ej. en pruebas) para usar siempre la llamada normal. */
  streaming = typeof fetch === 'function' && typeof TextDecoder !== 'undefined';

  listConversations(): Promise<QaConversationSummary[]> {
    return this.repository.list();
  }

  /** Al abrir una conversación, las acciones que quedaron sin decidir (página recargada) vencen. */
  async openConversation(id: string): Promise<QaConversation | null> {
    const conversation = await this.repository.get(id);
    if (conversation) void this.audit(() => this.repository.expirePending(conversation.id));
    return conversation;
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
          ...(result.actions?.length ? { actions: result.actions } : {}),
        },
      ].slice(-QA_MAX_STORED_TURNS),
    };
  }

  /**
   * Responde un pedido: eventos del grafo y, al final, `done` con la respuesta o `approval` si
   * quedó esperando que el usuario apruebe acciones de escritura.
   */
  ask(question: string, conversation: QaConversation, signal: AbortSignal): AsyncGenerator<QaAgentStreamEvent> {
    const providerId = this.codeAgent.agentProviderId();
    return this.pump(conversation.id, signal, null, (hooks) =>
      import('./qa-agent-graph').then(({ startQaAgentGraph }) =>
        startQaAgentGraph(
          this.gateway(providerId, hooks.emit),
          withFilesNote(question, this.attachments()),
          conversation,
          hooks,
        ),
      ),
    );
  }

  /** Reanuda una pregunta detenida con las decisiones del usuario. */
  resume(
    conversation: QaConversation,
    pause: QaAgentPause,
    decisions: QaApprovalDecision[],
    signal: AbortSignal,
  ): AsyncGenerator<QaAgentStreamEvent> {
    void this.audit(() => this.repository.recordDecisions(conversation.id, auditDecisions(pause, decisions)));
    return this.pump(conversation.id, signal, pause.threadId, (hooks) =>
      import('./qa-agent-graph').then(({ resumeQaAgentGraph }) => resumeQaAgentGraph(pause.threadId, decisions, hooks)),
    );
  }

  /** Descarta una pregunta detenida (cancelar, nueva conversación) y marca sus acciones como vencidas. */
  async discard(conversation: QaConversation | null, pause: QaAgentPause): Promise<void> {
    const { discardQaAgentThread } = await import('./qa-agent-graph');
    await discardQaAgentThread(pause.threadId);
    if (conversation) await this.audit(() => this.repository.expirePending(conversation.id));
  }

  /** Decisión del usuario sobre una acción, con el hash de los argumentos que aprobó (o editó). */
  decision(
    action: QaPendingAction,
    approved: boolean,
    options: { editedArgs?: Record<string, unknown>; confirmed?: boolean } = {},
  ): QaApprovalDecision {
    const args = options.editedArgs ?? action.args;
    return {
      id: action.id,
      approved,
      argsHash: hashArgs(args),
      ...(options.editedArgs ? { editedArgs: options.editedArgs } : {}),
      ...(options.confirmed ? { confirmed: true } : {}),
    };
  }

  /** Ejecuta el grafo en segundo plano y entrega sus eventos en orden (cola + `for await`). */
  private async *pump(
    conversationId: string,
    signal: AbortSignal,
    resumedThread: string | null,
    start: (hooks: { emit: (event: QaAgentEvent) => void; isCancelled: () => boolean }) => Promise<QaRunOutcome | null>,
  ): AsyncGenerator<QaAgentStreamEvent> {
    const queue: QaAgentEvent[] = [];
    let wake: (() => void) | null = null;
    const push = (event: QaAgentEvent) => {
      queue.push(event);
      if (event.type === 'action' && resumedThread) {
        const outcome = { ...event.outcome, id: `${resumedThread}:${event.outcome.id}` };
        void this.audit(() => this.repository.recordOutcome(conversationId, outcome));
      }
      wake?.();
    };
    let finished = false;
    const run = start({ emit: push, isCancelled: () => signal.aborted }).finally(() => {
      finished = true;
      wake?.();
    });
    run.catch(() => undefined); // el error se relanza abajo, al esperar `run`
    while (!finished || queue.length) {
      if (!queue.length) await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
      while (queue.length) yield queue.shift()!;
    }
    const outcome = await run;
    if (!outcome || signal.aborted) return;
    if (outcome.kind === 'pause') {
      void this.audit(() => this.repository.recordPending(conversationId, auditActions(outcome.pause)));
      yield { type: 'approval', pause: outcome.pause };
    } else yield { type: 'done', result: outcome.answer };
  }

  private gateway(providerId: string, emit: (event: QaAgentEvent) => void): QaAgentGateway {
    const auto: AutoChoice = {};
    return {
      llm: (messages, options) => this.callLlm(providerId, { thinking: !!options.thinking, auto }, messages, options),
      isFinalError: (error) => isFinalError(providerId, error),
      openCode: (scope) => this.openCode(scope, providerId, emit),
      tools: {
        azure: this.azure,
        azureWrite: this.azure,
        plans: this.plans,
        scenarios: this.scenarios,
        planDesk: this.planDesk,
        execution: this.execution,
        automation: this.azure,
        files: () => this.attachments(),
      },
    };
  }

  /** La auditoría nunca interrumpe al agente: si falla, se registra en consola. */
  private async audit(write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (error: unknown) {
      logWarning('[QA_AGENT] No se pudo registrar la auditoría de acciones', errorMessage(error) || error);
    }
  }

  /** Abre el código de una HU (id numérico) o de un repo del aplicativo por su nombre (sin HU). */
  private async openCode(
    scope: number | string,
    providerId: string,
    emit: (event: QaAgentEvent) => void,
  ): Promise<HuCodeAccess> {
    const base = {
      mode: 'code' as CodeExplorationInput['mode'],
      description: '',
      acceptanceCriteria: '',
      userRequest: '',
    };
    let input: CodeExplorationInput = { ...base, target: null };
    let commits: HuCodeAccess['commits'];
    if (typeof scope === 'number') {
      input = { ...base, target: null, workItemId: scope };
    } else if (scope !== ALL_REPOS) {
      const repo = await this.findRepo(scope);
      this.codeRepos.warmAppIndex([repo.name]);
      commits = async (branch) =>
        describeCommits(
          repo.name,
          branch || repo.defaultBranch || 'main',
          await firstValueFrom(this.codeRepos.listCommits(repo.projectId || '', repo.id, branch)),
        );
      input = {
        ...base,
        target: {
          project: repo.projectId || '',
          repositoryId: repo.id,
          repositoryName: repo.name,
          branch: repo.defaultBranch || 'main',
          commitId: '',
          scopePath: '/',
          baseBranch: '',
        },
      };
    }
    const codeEmit = (event: CodeAgentEvent) => {
      if (event.type === 'tool') emit({ type: 'tool', message: event.message });
      else if (event.message) emit({ type: 'progress', message: event.message });
    };
    const runner = new CodeAgentRunner(this.codeAgent.createGateway(input, codeEmit, providerId));
    runner.searchOptions = { thorough: true, maxFiles: 900, fallbackToApp: true, maxAppSearches: 8 };
    const session: CodeSession =
      scope === ALL_REPOS
        ? await this.openAppSession(runner)
        : await runner.openSession(input, codeEmit, { preloadDiffs: false });
    const filesReviewed = new Set<string>();
    return {
      label: session.repoLabel,
      runTool: (name, args) => runner.runTool(session, name, args, filesReviewed, codeEmit),
      ...(commits ? { commits } : {}),
      ...(session.workspaces.length
        ? {
            changes: (filter?: ChangesFilter) =>
              describeChanges(input.workItemId, session.workspaces, session.changeNotes, filter),
          }
        : {}),
    };
  }

  /** Todos los repos del aplicativo (los del filtro de la conexión), sin descargar ninguno. */
  private async openAppSession(runner: CodeAgentRunner): Promise<CodeSession> {
    const repos = await firstValueFrom(this.codeRepos.listRepositories(''));
    return runner.openAppSession(
      repos[0]?.projectId ?? '',
      repos.map((repo) => repo.name),
    );
  }

  /**
   * Busca el repo por nombre en la organización conectada (incluye el nombre exacto aunque el filtro
   * de la conexión sea otro); si no aparece, entre los repos del aplicativo (filtro de la conexión).
   */
  private async findRepo(name: string): Promise<AzureRepository> {
    const wanted = cleanRepoName(name);
    const searched =
      wanted.length >= 2 ? await firstValueFrom(this.codeRepos.searchRepositories(wanted)).catch(() => []) : [];
    let pick = pickRepo(wanted, searched);
    if (!pick.repo) {
      const listed = await firstValueFrom(this.codeRepos.listRepositories('')).catch(() => [] as AzureRepository[]);
      const own = pickRepo(wanted, listed);
      // Los del aplicativo primero: el buscador de GitHub trae repos de otros con un nombre parecido.
      const candidates = [
        ...own.candidates,
        ...pick.candidates.filter((r) => !own.candidates.some((o) => o.id === r.id)),
      ];
      pick = own.repo ? own : { repo: null, candidates };
    }
    if (pick.repo) return pick.repo;
    const names = pick.candidates.slice(0, 40).map((repo) => repo.name);
    throw new Error(
      names.length
        ? `No hay un repo único para "${wanted}". Repos del aplicativo: ${names.join(', ')}. Llama open_repo con el nombre exacto.`
        : `No encontré el repo "${wanted}" en la conexión de GitHub (Configuración → Código). Si es de Azure Repos, léelo con read_repo_file (dominio pipelines); si no, revisa el nombre o la conexión.`,
    );
  }

  /**
   * Streaming si el proveedor lo permite; si falla, la llamada normal (con reintentos). DeepSeek razona
   * en cada paso; si una llamada excede el tiempo, se repite sin razonamiento (igual que el agente de HU).
   * En Copilot manda el esfuerzo elegido en el chat.
   */
  private async callLlm(
    providerId: string,
    mode: { thinking: boolean; auto: AutoChoice },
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
          mode,
          options.onText,
        );
      } catch (error) {
        if (isFinalError(providerId, error)) throw error;
        logWarning('[QA_AGENT] Streaming no disponible, se usa la llamada normal', errorMessage(error) || error);
        options.onText('');
      }
    }
    return this.codeAgent.callAgentLlm(providerId, messages, options.tools, options.forceTool, mode).catch((error) => {
      if (!error?.thinkingTimeout) throw error;
      return this.codeAgent.callAgentLlm(providerId, messages, options.tools, options.forceTool, {
        ...mode,
        thinking: false,
      });
    });
  }
}

/** Seguir preguntando gastaría cupo para fallar igual. */
function isFinalError(providerId: string, error: unknown): boolean {
  return isQuotaError(error) || isCopilotTimeout(providerId, error);
}

export const QA_MAX_CHAT_FILE_BYTES = 3 * 1024 * 1024;
const QA_MAX_CHAT_FILES = 5;

/** El modelo solo sabe qué archivos hay (nunca su contenido). */
export function withFilesNote(question: string, files: readonly QaChatFile[]): string {
  if (!files.length) return question;
  const list = files.map((f) => `${f.name} (${f.type || 'sin tipo'}, ${Math.max(1, Math.round(f.size / 1024))} KB)`);
  return `${question}\n\n[Archivos adjuntos en el chat con 📎: ${list.join('; ')}]`;
}

/** Las filas de auditoría se identifican por hilo + llamada (los ids del modelo se pueden repetir). */
function auditActions(pause: QaAgentPause): QaPendingAction[] {
  return pause.actions.map((a) => ({ ...a, id: `${pause.threadId}:${a.id}` }));
}

function auditDecisions(pause: QaAgentPause, decisions: QaApprovalDecision[]): QaApprovalDecision[] {
  return decisions.map((d) => ({ ...d, id: `${pause.threadId}:${d.id}` }));
}
