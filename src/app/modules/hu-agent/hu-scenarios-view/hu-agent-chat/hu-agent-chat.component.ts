import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DEFAULT_HU_AGENT_PROMPTS, HuAgentPromptsService } from '@core/ai/hu-agent-prompts.service';
import { HuChatTurn, HuScenarioProposal } from '@core/ai/hu-agent-runner';
import { ScenarioChange, scenariosSignature } from '@core/ai/hu-scenario-ops';
import { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { AgentChatComponent } from '@shared/components/agent-chat/agent-chat.component';
import { AgentChatTurn } from '@shared/components/agent-chat/agent-chat.models';
import { AgentInputComponent } from '@shared/components/agent-chat/agent-input/agent-input.component';
import { AgentModelPickerComponent } from '@shared/components/agent-chat/agent-model-picker/agent-model-picker.component';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { errorMessage } from '@shared/utils/error-message';
import { cloneCase } from '@shared/utils/test-case-steps';
import { HuChatStore } from './hu-chat.store';
import { PanelSize } from './panel-size';

/** Guarda la matriz propuesta por el agente; lo implementa la vista de escenarios. */
export type ApplyScenariosFn = (cases: DetailedTestCase[], summary: string) => Promise<boolean>;

const STATUS_LABEL: Record<HuScenarioProposal['status'], string> = {
  pending: 'Pendiente',
  applied: 'Aplicada',
  discarded: 'Descartada',
  expired: 'Vencida',
};
const CHANGE_LABEL: Record<ScenarioChange['kind'], string> = { add: 'Nuevo', update: 'Cambio', delete: 'Elimina' };

/** Chat del agente de la HU: responde preguntas sobre la HU y el código que la implementó. */
@Component({
  selector: 'app-hu-agent-chat',
  imports: [BackdropDirective, AgentChatComponent, AgentInputComponent, AgentModelPickerComponent],
  providers: [HuChatStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './hu-agent-chat.component.html',
  styleUrls: ['./hu-agent-chat.component.scss'],
})
export class HuAgentChatComponent {
  private readonly prompts = inject(HuAgentPromptsService);
  private readonly injector = inject(Injector);
  readonly chat = inject(HuChatStore);
  protected readonly panel = new PanelSize();

  readonly hu = input<HUData | null>(null);
  /** Sin esta función el agente puede proponer, pero no aplicar. */
  readonly applyScenarios = input<ApplyScenariosFn | null>(null);
  private readonly messages = viewChild(AgentChatComponent);
  private readonly inputBox = viewChild(AgentInputComponent);

  readonly isOpen = signal(false);
  readonly showNotes = signal(false);
  /** Prompts frecuentes del usuario (Configuración), siempre visibles sobre la caja de texto. */
  protected readonly favorites = toSignal(this.prompts.prompts$, { initialValue: DEFAULT_HU_AGENT_PROMPTS });

  /** Propuesta que se está guardando y la que espera la segunda confirmación porque elimina escenarios. */
  readonly applyingIndex = signal<number | null>(null);
  readonly confirmIndex = signal<number | null>(null);

  protected readonly hasContext = computed(() => !!this.chat.record()?.technicalContext);
  protected readonly memoryLabel = computed(() => {
    if (this.hasContext()) {
      const updatedAt = this.chat.record()?.contextUpdatedAt;
      const date = updatedAt ? ` · ${new Date(updatedAt).toLocaleDateString('es-CO')}` : '';
      return `Contexto técnico del generador${date}`;
    }
    return /^\d+$/.test(String(this.hu()?.id || '').trim())
      ? 'Sin contexto técnico: leerá el código de la HU desde Azure'
      : 'Sin contexto técnico ni código vinculado';
  });

  constructor() {
    // Al abrir el chat, o si cambia la HU con el chat abierto, se trae su memoria.
    effect(() => {
      const hu = this.hu();
      if (this.isOpen()) untracked(() => void this.chat.load(hu));
    });
    // La conversación baja sola cuando llega algo nuevo.
    const turns = computed(() => this.chat.history().length);
    effect(() => {
      turns();
      this.chat.run();
      this.chat.isLoading();
      if (this.isOpen()) afterNextRender(() => this.messages()?.scrollToEnd(), { injector: this.injector });
    });
  }

  toggle(): void {
    this.isOpen.update((open) => !open);
    if (!this.isOpen()) return;
    void this.prompts.load();
    afterNextRender(() => this.inputBox()?.focus(), { injector: this.injector });
  }

  /** El chat compartido entrega turnos genéricos; aquí se recupera la propuesta de la HU. */
  protected proposalOf(turn: AgentChatTurn): HuScenarioProposal | undefined {
    return (turn as HuChatTurn).proposal;
  }

  protected statusLabel(status: HuScenarioProposal['status']): string {
    return STATUS_LABEL[status] || status;
  }

  protected changeLabel(kind: ScenarioChange['kind']): string {
    return CHANGE_LABEL[kind] || kind;
  }

  /** Escenarios completos que la propuesta elimina (piden una segunda confirmación). */
  protected deletedCases(proposal: HuScenarioProposal): string[] {
    return proposal.changes
      .filter((change) => change.kind === 'delete' && /^CP\d+$/.test(change.target))
      .map((change) => change.target);
  }

  async applyProposal(index: number, confirmed = false): Promise<void> {
    const proposal = this.chat.history()[index]?.proposal;
    const hu = this.hu();
    if (!proposal?.cases || proposal.status !== 'pending' || !hu || this.applyingIndex() !== null) return;
    if (!confirmed && this.deletedCases(proposal).length) {
      this.confirmIndex.set(index);
      return;
    }
    this.confirmIndex.set(null);
    // Si la matriz cambió desde la propuesta (edición manual u otra propuesta), aplicarla pisaría esos cambios.
    if (scenariosSignature(hu.detailedTestCases || []) !== proposal.baseSignature) {
      this.chat.setProposalStatus(index, 'expired');
      this.chat.error.set(
        'La matriz cambió desde que el agente hizo la propuesta. Pídele de nuevo el cambio para que lo haga sobre la versión actual.',
      );
      return;
    }
    await this.save(index, proposal.cases, proposal.changes.length);
  }

  private async save(index: number, cases: DetailedTestCase[], changes: number): Promise<void> {
    const apply = this.applyScenarios();
    if (!apply) {
      this.chat.error.set('Esta vista no permite aplicar cambios a la matriz.');
      return;
    }
    this.applyingIndex.set(index);
    this.chat.error.set(null);
    try {
      const plural = changes === 1 ? '' : 's';
      const summary = `Agente: ${changes} cambio${plural} aplicado${plural} a la matriz`;
      if (await apply(cases.map(cloneCase), summary)) this.chat.setProposalStatus(index, 'applied');
      else this.chat.error.set('No se pudo guardar la propuesta. La matriz quedó como estaba.');
    } catch (error) {
      this.chat.error.set(`No se pudo guardar la propuesta: ${errorMessage(error) || error}`);
    } finally {
      this.applyingIndex.set(null);
    }
  }

  discardProposal(index: number): void {
    this.confirmIndex.set(null);
    if (this.chat.history()[index]?.proposal?.status === 'pending') this.chat.setProposalStatus(index, 'discarded');
  }

  async forgetNotes(): Promise<void> {
    if (await this.chat.forgetNotes()) this.showNotes.set(false);
  }
}
