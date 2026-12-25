import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { HuAgentRecord, HuAgentService, HuAgentStreamEvent } from '@core/ai/hu-agent.service';
import { HuAgentHu, HuChatTurn, HuScenarioProposal, compactScenarios } from '@core/ai/hu-agent-runner';
import { HUData } from '@domain/models/hu-data.model';
import { AgentChatRun } from '@shared/components/agent-chat/agent-chat.models';
import { renderAgentMarkdown } from '@shared/utils/agent-markdown';
import { describeError, errorMessage } from '@shared/utils/error-message';
import { logWarning } from '@shared/utils/log-error';
import { cloneCase } from '@shared/utils/test-case-steps';
import { Subscription } from 'rxjs';

const EMPTY_RECORD: HuAgentRecord = {
  technicalContext: '',
  notes: [],
  history: [],
  codeSource: null,
  filesReviewed: [],
  contextUpdatedAt: null,
};

/**
 * De quién es la memoria: lo aprendido del código es de la HU; la conversación y sus propuestas,
 * de la HU dentro de este plan.
 */
interface MemoryKeys {
  hu: string;
  chat: string;
}

function keysOf(hu: HUData | null): MemoryKeys {
  const key = String(hu?.id || '').trim();
  const dbUuid = String(hu?.dbUuid || '').trim();
  return { hu: key, chat: dbUuid ? `${key}#${dbUuid}` : key };
}

/** Conversación con el agente de la HU: memoria guardada, pregunta en curso y estado de las propuestas. */
@Injectable()
export class HuChatStore {
  private readonly agent = inject(HuAgentService);

  readonly record = signal<HuAgentRecord | null>(null);
  readonly history = computed(() => this.record()?.history ?? []);
  readonly isLoading = signal(false);
  readonly loadError = signal<string | null>(null);

  readonly question = signal('');
  /** Respuesta que se está escribiendo; `null` si el agente no está trabajando. */
  readonly run = signal<AgentChatRun | null>(null);
  readonly isRunning = computed(() => this.run() !== null);
  readonly error = signal<string | null>(null);

  private keys: MemoryKeys = keysOf(null);
  private loadedKey = '';
  private answer: Subscription | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.answer?.unsubscribe());
  }

  /** Trae la memoria de la HU si la que hay es de otra (o de otro plan). */
  async load(hu: HUData | null): Promise<void> {
    const keys = keysOf(hu);
    if (!keys.hu || keys.chat === this.loadedKey) return;
    this.keys = keys;
    this.isLoading.set(true);
    this.loadError.set(null);
    try {
      const record = await this.agent.load(keys.hu, keys.chat);
      if (keys !== this.keys) return; // mientras cargaba se abrió otra HU
      this.record.set(record);
      this.loadedKey = keys.chat;
    } catch (error) {
      this.loadError.set(
        /hu_agent_memory/i.test(describeError(error, ''))
          ? 'Falta aplicar la migración hu_agent_memory.sql en la base de datos.'
          : `No se pudo cargar la memoria de la HU: ${errorMessage(error) || error}`,
      );
      this.record.set(EMPTY_RECORD);
    } finally {
      if (keys === this.keys) this.isLoading.set(false);
    }
  }

  async ask(hu: HUData | null): Promise<void> {
    const question = this.question().trim();
    if (!question || this.isRunning() || !hu || !this.record()) return;
    // El id de la HU en el plan puede llegar después de abrir el chat: así se usa la memoria de este plan.
    await this.load(hu);
    const record = this.record();
    if (!record || this.isRunning()) return;
    this.question.set('');
    this.error.set(null);
    this.run.set({ question, plan: [], activity: [], notes: [], draftHtml: '' });
    this.answer = this.agent.ask(question, toAgentHu(hu, this.keys.hu), record).subscribe({
      next: (event) => {
        if (event.type === 'done') this.save(this.agent.applyAnswer(record, question, event.result));
        else this.run.update((run) => run && withEvent(run, event));
      },
      error: (error) => {
        this.run.set(null);
        this.question.set(question);
        this.error.set(describeError(error, 'El agente no pudo responder. Intenta de nuevo.'));
      },
      complete: () => this.run.set(null),
    });
  }

  /** Detiene la respuesta y deja la pregunta escrita para corregirla. */
  stop(): void {
    this.answer?.unsubscribe();
    this.question.set(this.run()?.question ?? '');
    this.run.set(null);
  }

  /** Limpia la conversación de este plan; lo aprendido del código es de la HU y se olvida aparte. */
  async clearConversation(): Promise<void> {
    const record = this.record();
    if (!record || this.isRunning()) return;
    try {
      await this.agent.clearConversation(this.keys.hu, this.keys.chat, record.notes);
      this.record.set({ ...record, history: [] });
    } catch (error) {
      this.error.set(`No se pudo limpiar la conversación: ${errorMessage(error) || error}`);
    }
  }

  /** Olvida lo aprendido del código de la HU. Devuelve si se pudo guardar. */
  async forgetNotes(): Promise<boolean> {
    const record = this.record();
    if (!record || this.isRunning()) return false;
    try {
      await this.agent.saveConversation(this.keys.hu, record.history, [], this.keys.chat);
      this.record.set({ ...record, notes: [] });
      return true;
    } catch (error) {
      this.error.set(`No se pudo olvidar lo aprendido: ${errorMessage(error) || error}`);
      return false;
    }
  }

  setProposalStatus(index: number, status: HuScenarioProposal['status']): void {
    const record = this.record();
    if (!record) return;
    const history = record.history.map((turn, i): HuChatTurn => {
      if (i !== index || !turn.proposal) return turn;
      // La matriz propuesta solo hace falta mientras se puede aplicar.
      const cases = status === 'pending' ? turn.proposal.cases : undefined;
      return { ...turn, proposal: { ...turn.proposal, status, cases } };
    });
    this.save({ ...record, history });
  }

  /** Muestra la conversación y la guarda por detrás. */
  private save(record: HuAgentRecord): void {
    this.record.set(record);
    this.agent
      .saveConversation(this.keys.hu, record.history, record.notes, this.keys.chat)
      .catch((error) => logWarning('No se guardó la conversación con el agente de la HU', error));
  }
}

function withEvent(run: AgentChatRun, event: Exclude<HuAgentStreamEvent, { type: 'done' }>): AgentChatRun {
  const learned = run.notes.filter((note) => !note.highlight);
  const proposal = run.notes.filter((note) => note.highlight);
  switch (event.type) {
    case 'plan':
      return { ...run, plan: event.steps, planNote: event.needsCode ? 'revisando el código' : undefined };
    case 'tool':
    case 'progress':
      return { ...run, activity: [...run.activity, event.message].slice(-6) };
    case 'note':
      return { ...run, notes: [...learned, { text: `Aprendido: ${event.note}` }, ...proposal] };
    case 'proposal': {
      const text = `Propuesta para la matriz: ${event.changes.length} cambio(s)`;
      return { ...run, notes: event.changes.length ? [...learned, { text, highlight: true }] : learned };
    }
    case 'draft':
      return { ...run, draftHtml: event.text ? renderAgentMarkdown(event.text) : '' };
  }
}

function toAgentHu(hu: HUData, id: string): HuAgentHu {
  const cases = hu.detailedTestCases ?? [];
  return {
    id,
    title: hu.title || '',
    description: hu.originalInput?.description || '',
    criteria: hu.originalInput?.acceptanceCriteria || '',
    scenarios: compactScenarios(cases),
    cases: cases.map(cloneCase),
  };
}
