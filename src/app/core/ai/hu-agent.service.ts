import { describeChanges, type ChangesFilter } from './code-agent-changes';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { HuAgentMemoryGateway } from '@domain/models/hu-agent-memory/gateway/hu-agent-memory.gateway';
import { CodeExplorerAgentService, isCopilotTimeout } from './code-explorer-agent.service';
import { ChatMessage, CodeAgentRunner, CodeSession } from './code-agent-runner';
import type { AutoChoice } from './code-agent-types';
import {
  HuAgentAnswer,
  HuAgentEvent,
  HuAgentHu,
  HuAgentMemory,
  HuAgentRunner,
  HuChatTurn,
  HuCodeAccess,
  mergeNotes,
} from './hu-agent-runner';
import { CodeAgentEvent, CodeExplorationInput } from '@domain/models/code-agent.model';
import { SessionService } from '@core/auth/session.service';
import { isQuotaError } from './ai-quota';
import { errorMessage } from '@shared/utils/error-message';
import { logWarning } from '@shared/utils/log-error';

/** Cómo el generador llegó al código de la HU: se reutiliza para leerlo en vivo desde el chat. */
export type HuCodeSource = Pick<
  CodeExplorationInput,
  'workItemId' | 'excludedGroups' | 'extraTargets' | 'ignoreWorkItemGroups' | 'target' | 'mode'
>;

export interface HuAgentRecord extends HuAgentMemory {
  codeSource: HuCodeSource | null;
  filesReviewed: string[];
  contextUpdatedAt: string | null;
}

export type HuAgentStreamEvent = HuAgentEvent | { type: 'done'; result: HuAgentAnswer };

const MAX_STORED_TURNS = 40;

/**
 * Agente de preguntas de la HU: memoria en Supabase (hu_agent_memory) + HuAgentRunner con el
 * proveedor de IA activo y las mismas herramientas de código del generador.
 */
@Injectable({ providedIn: 'root' })
export class HuAgentService {
  private readonly memory = inject(HuAgentMemoryGateway);
  private readonly session = inject(SessionService);
  private codeAgent = inject(CodeExplorerAgentService);

  /**
   * huKey: la HU (contexto técnico del generador y hechos del código, compartidos por todos sus planes).
   * chatKey: la HU dentro de un plan (conversación y propuestas sobre ESA matriz). Si no se da, es la HU.
   */
  async load(huKey: string, chatKey = huKey): Promise<HuAgentRecord> {
    const empty: HuAgentRecord = {
      technicalContext: '',
      notes: [],
      history: [],
      codeSource: null,
      filesReviewed: [],
      contextUpdatedAt: null,
    };
    if (!huKey.trim()) return empty;
    const keys = Array.from(new Set([huKey.trim(), chatKey.trim()].filter(Boolean)));
    const data = await this.memory.findByKeys(keys);
    const base = data.find((row) => row.hu_key === huKey.trim());
    const chat = data.find((row) => row.hu_key === chatKey.trim());
    const source =
      base?.code_source && Object.keys(base.code_source).length ? (base.code_source as HuCodeSource) : null;
    return {
      technicalContext: base?.technical_context || '',
      notes: Array.isArray(base?.notes) ? base.notes : [],
      history: Array.isArray(chat?.messages) ? (chat.messages as HuChatTurn[]) : [],
      codeSource: source,
      filesReviewed: Array.isArray(base?.files_reviewed) ? base.files_reviewed : [],
      contextUpdatedAt: base?.context_updated_at || null,
    };
  }

  /** El generador guarda aquí el contexto técnico apenas el agente de código termina. */
  async saveTechnicalContext(
    huKey: string,
    technicalContext: string,
    codeSource: HuCodeSource,
    filesReviewed: string[],
  ): Promise<void> {
    if (!huKey.trim() || !technicalContext.trim()) return;
    const userId = await this.userId();
    await this.memory.upsert({
      user_id: userId,
      hu_key: huKey.trim(),
      technical_context: technicalContext,
      code_source: codeSource as Record<string, unknown>,
      files_reviewed: filesReviewed.slice(0, 200),
      context_updated_at: new Date().toISOString(),
    });
  }

  async saveConversation(huKey: string, history: HuChatTurn[], notes: string[], chatKey = huKey): Promise<void> {
    const userId = await this.userId();
    // La matriz propuesta solo se guarda mientras la propuesta está pendiente.
    const messages = history
      .slice(-MAX_STORED_TURNS)
      .map((turn) =>
        turn.proposal && turn.proposal.status !== 'pending'
          ? { ...turn, proposal: { ...turn.proposal, cases: undefined } }
          : turn,
      );
    const rows =
      chatKey.trim() === huKey.trim()
        ? [{ user_id: userId, hu_key: huKey.trim(), messages, notes }]
        : [
            { user_id: userId, hu_key: huKey.trim(), notes },
            { user_id: userId, hu_key: chatKey.trim(), messages },
          ];
    for (const row of rows) {
      await this.memory.upsert(row);
    }
  }

  /** Borra la conversación de este plan; conserva el contexto técnico y, si se pasan, los hechos aprendidos. */
  async clearConversation(huKey: string, chatKey = huKey, keepNotes: string[] = []): Promise<void> {
    await this.saveConversation(huKey, [], keepNotes, chatKey);
  }

  /**
   * Responde una pregunta. Emite el plan, las herramientas que usa y el resultado final.
   * Al terminar guarda la conversación y los hechos nuevos en la memoria de la HU.
   */
  ask(question: string, hu: HuAgentHu, record: HuAgentRecord): Observable<HuAgentStreamEvent> {
    return new Observable<HuAgentStreamEvent>((observer) => {
      let cancelled = false;
      (async () => {
        const providerId = await this.codeAgent.agentProviderId();
        // DeepSeek siempre planifica y razona. En Copilot manda el esfuerzo elegido en el chat.
        const deep = providerId !== 'github-models';
        const emit = (event: HuAgentEvent) => {
          if (!cancelled) observer.next(event);
        };
        const codeSource = this.resolveCodeSource(hu.id, record.codeSource);
        const mode = { thinking: deep, auto: {} as AutoChoice };
        const runner = new HuAgentRunner({
          llm: (messages, options) => this.callLlm(providerId, mode, messages, options),
          openCode: codeSource ? () => this.openCode(codeSource, hu, providerId, emit) : null,
        });
        const result = await runner.ask(question, hu, record, emit, () => cancelled, { deep });
        if (!result || cancelled) return;
        observer.next({ type: 'done', result });
        observer.complete();
      })().catch((error) => {
        if (!cancelled) observer.error(error);
      });
      return () => {
        cancelled = true;
      };
    });
  }

  /** Une la respuesta a la memoria (para mostrar y guardar). */
  applyAnswer(record: HuAgentRecord, question: string, result: HuAgentAnswer): HuAgentRecord {
    const now = new Date().toISOString();
    return {
      ...record,
      notes: mergeNotes(record.notes, result.newNotes),
      history: (
        [
          ...record.history,
          { role: 'user', content: question, at: now },
          {
            role: 'assistant',
            content: result.answer,
            at: now,
            sources: result.sources,
            plan: result.plan,
            stats: result.stats,
            ...(result.proposal ? { proposal: result.proposal } : {}),
          },
        ] as HuChatTurn[]
      ).slice(-MAX_STORED_TURNS),
    };
  }

  /** Sin origen guardado, una HU con ID numérico de Azure aún permite leer sus PRs vinculados. */
  private resolveCodeSource(huKey: string, saved: HuCodeSource | null): HuCodeSource | null {
    if (saved && (saved.workItemId || saved.target || saved.extraTargets?.length)) return saved;
    const workItemId = Number(huKey);
    return Number.isInteger(workItemId) && workItemId > 0
      ? { workItemId, mode: 'code' as CodeExplorationInput['mode'], target: null }
      : null;
  }

  private async openCode(
    source: HuCodeSource,
    hu: HuAgentHu,
    providerId: string,
    emit: (event: HuAgentEvent) => void,
  ): Promise<HuCodeAccess> {
    const input: CodeExplorationInput = {
      target: source.target || null,
      workItemId: source.workItemId,
      excludedGroups: source.excludedGroups,
      extraTargets: source.extraTargets,
      ignoreWorkItemGroups: source.ignoreWorkItemGroups,
      mode: source.mode || ('code' as CodeExplorationInput['mode']),
      description: hu.description,
      acceptanceCriteria: hu.criteria,
      userRequest: '',
    };
    const codeEmit = (event: CodeAgentEvent) => {
      if (event.type === 'tool') emit({ type: 'tool', message: event.message });
      else if (event.message) emit({ type: 'progress', message: event.message });
    };
    const runner = new CodeAgentRunner(this.codeAgent.createGateway(input, codeEmit, providerId));
    // El chat responde una pregunta concreta: vale más encontrar el archivo que ahorrar lecturas.
    // Los flujos cruzan microservicios: más búsquedas en el aplicativo que el generador (4).
    runner.searchOptions = { thorough: true, maxFiles: 900, fallbackToApp: true, maxAppSearches: 8 };
    const session: CodeSession = await runner.openSession(input, codeEmit, { preloadDiffs: false });
    const filesReviewed = new Set<string>();
    return {
      label: session.repoLabel,
      runTool: (name, args) => runner.runTool(session, name, args, filesReviewed, codeEmit),
      ...(session.workspaces.length
        ? {
            changes: (filter?: ChangesFilter) =>
              describeChanges(input.workItemId, session.workspaces, session.changeNotes, filter),
          }
        : {}),
    };
  }

  /**
   * Llamada del agente: en streaming (la respuesta aparece mientras se escribe) y, si falla, la llamada
   * normal, que reintenta y se adapta (modelo que no acepta forzar herramienta, timeout con razonamiento).
   * DeepSeek razona en cada paso; si una llamada excede el tiempo, se repite sin razonamiento.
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
        if (isQuotaError(error) || isCopilotTimeout(providerId, error)) throw error;
        logWarning('[HU_AGENT] Streaming no disponible, se usa la llamada normal', errorMessage(error) || error);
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

  /** Se puede apagar (p. ej. en pruebas) para usar siempre la llamada normal. */
  streaming = typeof fetch === 'function' && typeof TextDecoder !== 'undefined';

  private async userId(): Promise<string> {
    return this.session.requireVerifiedUserId('Sesión inválida. Inicia sesión nuevamente.');
  }
}
