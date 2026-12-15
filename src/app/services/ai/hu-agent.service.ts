import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { SupabaseClientService } from '../database/supabase-client.service';
import { CodeExplorerAgentService } from './code-explorer-agent.service';
import { CodeAgentRunner, CodeSession } from './code-agent-runner';
import { HuAgentAnswer, HuAgentEvent, HuAgentHu, HuAgentMemory, HuAgentRunner, HuChatTurn, HuCodeAccess, mergeNotes } from './hu-agent-runner';
import { CodeExplorationInput } from '../../models/code-agent.model';

/** Cómo el generador llegó al código de la HU: se reutiliza para leerlo en vivo desde el chat. */
export type HuCodeSource = Pick<CodeExplorationInput, 'workItemId' | 'excludedGroups' | 'extraTargets' | 'ignoreWorkItemGroups' | 'target' | 'mode'>;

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
  constructor(private supabaseClient: SupabaseClientService, private codeAgent: CodeExplorerAgentService) {}

  private get db() {
    return this.supabaseClient.supabase;
  }

  async load(huKey: string): Promise<HuAgentRecord> {
    const empty: HuAgentRecord = { technicalContext: '', notes: [], history: [], codeSource: null, filesReviewed: [], contextUpdatedAt: null };
    if (!huKey.trim()) return empty;
    const { data, error } = await this.db.from('hu_agent_memory')
      .select('technical_context, code_source, files_reviewed, notes, messages, context_updated_at')
      .eq('hu_key', huKey.trim()).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return empty;
    const source = data.code_source && Object.keys(data.code_source).length ? data.code_source as HuCodeSource : null;
    return {
      technicalContext: data.technical_context || '',
      notes: Array.isArray(data.notes) ? data.notes : [],
      history: Array.isArray(data.messages) ? data.messages : [],
      codeSource: source,
      filesReviewed: Array.isArray(data.files_reviewed) ? data.files_reviewed : [],
      contextUpdatedAt: data.context_updated_at || null,
    };
  }

  /** El generador guarda aquí el contexto técnico apenas el agente de código termina. */
  async saveTechnicalContext(huKey: string, technicalContext: string, codeSource: HuCodeSource, filesReviewed: string[]): Promise<void> {
    if (!huKey.trim() || !technicalContext.trim()) return;
    const userId = await this.userId();
    const { error } = await this.db.from('hu_agent_memory').upsert({
      user_id: userId,
      hu_key: huKey.trim(),
      technical_context: technicalContext,
      code_source: codeSource,
      files_reviewed: filesReviewed.slice(0, 200),
      context_updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id,hu_key' });
    if (error) throw new Error(error.message);
  }

  async saveConversation(huKey: string, history: HuChatTurn[], notes: string[]): Promise<void> {
    const userId = await this.userId();
    const { error } = await this.db.from('hu_agent_memory').upsert({
      user_id: userId,
      hu_key: huKey.trim(),
      // La matriz propuesta solo se guarda mientras la propuesta está pendiente.
      messages: history.slice(-MAX_STORED_TURNS).map((turn) => turn.proposal && turn.proposal.status !== 'pending'
        ? { ...turn, proposal: { ...turn.proposal, cases: undefined } }
        : turn),
      notes,
    }, { onConflict: 'user_id,hu_key' });
    if (error) throw new Error(error.message);
  }

  /** Borra la conversación y los hechos aprendidos (conserva el contexto técnico del generador). */
  async clearConversation(huKey: string): Promise<void> {
    await this.saveConversation(huKey, [], []);
  }

  /**
   * Responde una pregunta. Emite el plan, las herramientas que usa y el resultado final.
   * Al terminar guarda la conversación y los hechos nuevos en la memoria de la HU.
   */
  /** deep = "Pensar a fondo": plan obligatorio y, con DeepSeek, razonamiento del modelo. */
  ask(question: string, hu: HuAgentHu, record: HuAgentRecord, deep = false): Observable<HuAgentStreamEvent> {
    return new Observable<HuAgentStreamEvent>((observer) => {
      let cancelled = false;
      (async () => {
        const providerId = this.codeAgent.agentProviderId();
        const emit = (event: HuAgentEvent) => { if (!cancelled) observer.next(event); };
        const codeSource = this.resolveCodeSource(hu.id, record.codeSource);
        const runner = new HuAgentRunner({
          // En "Pensar a fondo" DeepSeek razona; si una llamada excede el tiempo, se repite sin razonamiento.
          llm: (messages, options) => this.codeAgent.callAgentLlm(providerId, messages, options.tools, options.forceTool, { thinking: deep && providerId === 'deepseek' })
            .catch((error) => {
              if (!error?.thinkingTimeout) throw error;
              return this.codeAgent.callAgentLlm(providerId, messages, options.tools, options.forceTool, { thinking: false });
            }),
          openCode: codeSource ? () => this.openCode(codeSource, hu, providerId, emit) : null,
        });
        const result = await runner.ask(question, hu, record, emit, () => cancelled, { deep });
        if (!result || cancelled) return;
        observer.next({ type: 'done', result });
        observer.complete();
      })().catch((error) => { if (!cancelled) observer.error(error); });
      return () => { cancelled = true; };
    });
  }

  /** Une la respuesta a la memoria (para mostrar y guardar). */
  applyAnswer(record: HuAgentRecord, question: string, result: HuAgentAnswer): HuAgentRecord {
    const now = new Date().toISOString();
    return {
      ...record,
      notes: mergeNotes(record.notes, result.newNotes),
      history: ([
        ...record.history,
        { role: 'user', content: question, at: now },
        { role: 'assistant', content: result.answer, at: now, sources: result.sources, plan: result.plan, stats: result.stats, ...(result.proposal ? { proposal: result.proposal } : {}) },
      ] as HuChatTurn[]).slice(-MAX_STORED_TURNS),
    };
  }

  /** Sin origen guardado, una HU con ID numérico de Azure aún permite leer sus PRs vinculados. */
  private resolveCodeSource(huKey: string, saved: HuCodeSource | null): HuCodeSource | null {
    if (saved && (saved.workItemId || saved.target || saved.extraTargets?.length)) return saved;
    const workItemId = Number(huKey);
    return Number.isInteger(workItemId) && workItemId > 0 ? { workItemId, mode: 'code' as CodeExplorationInput['mode'], target: null } : null;
  }

  private async openCode(source: HuCodeSource, hu: HuAgentHu, providerId: string, emit: (event: HuAgentEvent) => void): Promise<HuCodeAccess> {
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
    const codeEmit = (event: { type: string; message: string }) => {
      if (event.type === 'tool') emit({ type: 'tool', message: event.message });
      else if (event.message) emit({ type: 'progress', message: event.message });
    };
    const runner = new CodeAgentRunner(this.codeAgent.createGateway(input, codeEmit as any, providerId));
    const session: CodeSession = await runner.openSession(input, codeEmit as any);
    const filesReviewed = new Set<string>();
    return {
      label: session.repoLabel,
      runTool: (name, args) => runner.runTool(session, name, args, filesReviewed, codeEmit as any),
    };
  }

  private async userId(): Promise<string> {
    const { data } = await this.db.auth.getUser();
    const id = data?.user?.id;
    if (!id) throw new Error('Sesión inválida. Inicia sesión nuevamente.');
    return id;
  }
}
