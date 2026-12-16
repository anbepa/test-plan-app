import { AfterViewChecked, ChangeDetectorRef, Component, ElementRef, Input, OnChanges, OnDestroy, SimpleChanges, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { DetailedTestCase, HUData } from '../../../models/hu-data.model';
import { HuAgentRecord, HuAgentService } from '../../../services/ai/hu-agent.service';
import { HuAgentHu, HuAgentStats, HuChatTurn, HuScenarioProposal, compactScenarios } from '../../../services/ai/hu-agent-runner';

const DEEP_KEY = 'hu-agent-deep';
import { ScenarioChange, scenariosSignature } from '../../../services/ai/hu-scenario-ops';

/** Guarda la matriz propuesta por el agente; lo implementa la vista de escenarios. */
export type ApplyScenariosFn = (cases: DetailedTestCase[], summary: string) => Promise<boolean>;
import { renderAgentMarkdown } from '../../../shared/utils/agent-markdown';
import { renderMermaidDiagrams } from '../../../shared/utils/mermaid-diagrams';

/** Chat del agente de la HU: responde preguntas sobre la HU y el código que la implementó. */
@Component({
  selector: 'app-hu-agent-chat',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './hu-agent-chat.component.html',
  styleUrls: ['./hu-agent-chat.component.css'],
})
export class HuAgentChatComponent implements OnChanges, OnDestroy, AfterViewChecked {
  @Input() hu: HUData | null = null;
  /** Sin esta función el agente puede proponer, pero no aplicar. */
  @Input() applyScenarios: ApplyScenariosFn | null = null;
  @ViewChild('scroller') scroller?: ElementRef<HTMLElement>;
  @ViewChild('questionBox') questionBox?: ElementRef<HTMLTextAreaElement>;

  open = false;
  loadingMemory = false;
  record: HuAgentRecord | null = null;
  memoryError: string | null = null;
  question = '';
  running = false;
  runPlan: string[] = [];
  runNeedsCode = false;
  runActivity: string[] = [];
  runNotes: string[] = [];
  runError: string | null = null;
  runProposalCount = 0;
  /** Respuesta mientras el modelo la escribe (streaming). */
  runDraftHtml = '';
  /** "Pensar a fondo": plan obligatorio y razonamiento del modelo. Se recuerda en este navegador. */
  deep = readDeepPreference();
  applyingIndex: number | null = null;
  /** Propuesta que elimina escenarios esperando la segunda confirmación. */
  confirmIndex: number | null = null;
  pendingQuestion = '';
  showNotes = false;
  private sub?: Subscription;
  private loadedKey = '';
  private htmlCache = new Map<string, string>();

  /**
   * Prompts de uso frecuente, siempre visibles sobre la caja de texto. Al tocarlos llenan la pregunta
   * (no la envían) para que el QA la ajuste; los que necesitan revisar el código encienden "Pensar a fondo".
   */
  readonly favorites: { label: string; text: string; deep: boolean }[] = [
    {
      label: 'Diagrama del flujo de datos',
      deep: true,
      text: 'Quiero entender cómo se crea y se mueve la data en esta HU, desde la pantalla o el archivo de entrada hasta las tablas y el estado final.\n'
        + 'Revisa el código y arma:\n'
        + '1. Un diagrama de secuencia en Mermaid: Usuario → Front → microservicio(s) → base de datos, con el endpoint o método real en cada llamada.\n'
        + '2. Un diagrama de flujo en Mermaid con cada validación y a dónde va el dato si pasa o si falla (tabla, estado, mensaje).\n'
        + '3. Una tabla: paso | archivo:línea | tabla que lee o escribe.\n'
        + '4. Qué escenarios (CP) cubren cada camino y qué camino no tiene escenario.\n'
        + 'Usa nombres reales del código y marca "(no verificado)" lo que no confirmes. No propongas cambios a la matriz.',
    },
    {
      label: 'Explicación funcional + queries',
      deep: true,
      text: 'Explícame esta HU breve y directo, como a un funcional que no conoce el sistema: qué hace por cada criterio de aceptación.\n'
        + 'Por cada ítem dame el query SQL literal del código que lo implementa (en bloque sql) con su fuente archivo:línea. '
        + 'Si un ítem no tiene query, dilo.',
    },
    {
      label: 'Quitar data de prueba de la matriz',
      deep: false,
      text: 'Sin cambiar la lógica de los escenarios, quita la data de prueba (radicados, NIT, nombres, números de factura, fechas, '
        + 'plantillas, celdas y filas) de las precondiciones y de los pasos de todos los escenarios, para dejarlos más directos. '
        + 'No toques títulos ni resultados esperados. Déjalo como propuesta.',
    },
  ];

  readonly suggestions = [
    '¿De dónde salen los datos que muestra la pantalla de esta HU?',
    '¿Qué consulta SQL usa la HU y con qué filtros?',
    '¿Qué valida el código para cada criterio de aceptación?',
    '¿Qué datos necesito preparar en QA para probar el primer escenario?',
  ];

  constructor(private agent: HuAgentService, private cdr: ChangeDetectorRef) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['hu'] && this.open && this.chatKey !== this.loadedKey) this.loadMemory();
  }

  /** Los bloques ```mermaid de las respuestas se dibujan cuando ya están en pantalla. */
  ngAfterViewChecked(): void {
    const root = this.scroller?.nativeElement;
    if (root?.querySelector('.md-diagram:not([data-state])')) void renderMermaidDiagrams(root);
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  get huKey(): string {
    return String(this.hu?.id || '').trim();
  }

  /** La conversación y sus propuestas son de la HU dentro de este plan; el contexto técnico es de la HU. */
  get chatKey(): string {
    const dbUuid = String(this.hu?.dbUuid || '').trim();
    return dbUuid ? `${this.huKey}#${dbUuid}` : this.huKey;
  }

  get history(): HuChatTurn[] {
    return this.record?.history || [];
  }

  get memoryLabel(): string {
    if (!this.record) return '';
    if (this.record.technicalContext) {
      const date = this.record.contextUpdatedAt ? new Date(this.record.contextUpdatedAt).toLocaleDateString('es-CO') : '';
      return `Contexto técnico del generador${date ? ` · ${date}` : ''}`;
    }
    return /^\d+$/.test(this.huKey) ? 'Sin contexto técnico: leerá el código de la HU desde Azure' : 'Sin contexto técnico ni código vinculado';
  }

  get hasContext(): boolean {
    return !!this.record?.technicalContext;
  }

  toggle(): void {
    this.open = !this.open;
    if (this.open) {
      if (this.chatKey !== this.loadedKey) this.loadMemory();
      setTimeout(() => { this.scrollToEnd(); this.questionBox?.nativeElement.focus(); }, 50);
    }
  }

  async loadMemory(): Promise<void> {
    if (!this.huKey) return;
    this.loadingMemory = true;
    this.memoryError = null;
    this.cdr.detectChanges();
    try {
      this.record = await this.agent.load(this.huKey, this.chatKey);
      this.loadedKey = this.chatKey;
    } catch (error: any) {
      this.memoryError = /hu_agent_memory/i.test(error?.message || '')
        ? 'Falta aplicar la migración hu_agent_memory.sql en la base de datos.'
        : `No se pudo cargar la memoria de la HU: ${error?.message || error}`;
      this.record = { technicalContext: '', notes: [], history: [], codeSource: null, filesReviewed: [], contextUpdatedAt: null };
    } finally {
      this.loadingMemory = false;
      this.cdr.detectChanges();
      this.scrollToEnd();
    }
  }

  /** Llena la pregunta con un prompt frecuente (sin enviarla) y enciende "Pensar a fondo" si lo necesita. */
  useFavorite(favorite: { text: string; deep: boolean }): void {
    if (this.running) return;
    this.question = favorite.text;
    if (favorite.deep && !this.deep) this.toggleDeep();
    setTimeout(() => {
      const box = this.questionBox?.nativeElement;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      box.scrollTop = box.scrollHeight;
    });
  }

  useSuggestion(text: string): void {
    this.question = text;
    this.send();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      this.send();
    }
  }

  async send(): Promise<void> {
    const question = this.question.trim();
    if (!question || this.running || !this.hu || !this.record) return;
    // El id del registro de la HU en el plan puede llegar después de abrir el chat: memoria del plan correcto.
    if (this.chatKey !== this.loadedKey) await this.loadMemory();
    if (!this.record || this.running) return;
    this.question = '';
    this.pendingQuestion = question;
    this.running = true;
    this.runPlan = [];
    this.runActivity = [];
    this.runNotes = [];
    this.runProposalCount = 0;
    this.runDraftHtml = '';
    this.runError = null;
    this.cdr.detectChanges();
    this.scrollToEnd();

    const record = this.record;
    this.sub = this.agent.ask(question, this.toAgentHu(this.hu), record, this.deep).subscribe({
      next: (event) => {
        if (event.type === 'plan') { this.runPlan = event.steps; this.runNeedsCode = event.needsCode; }
        else if (event.type === 'tool' || event.type === 'progress') this.runActivity = [...this.runActivity, event.message].slice(-6);
        else if (event.type === 'note') this.runNotes = [...this.runNotes, event.note];
        else if (event.type === 'proposal') this.runProposalCount = event.changes.length;
        else if (event.type === 'draft') this.runDraftHtml = event.text ? renderAgentMarkdown(event.text) : '';
        else if (event.type === 'done') {
          this.record = this.agent.applyAnswer(record, question, event.result);
          this.agent.saveConversation(this.huKey, this.record.history, this.record.notes, this.chatKey)
            .catch((error) => console.warn('[HU_AGENT] No se guardó la conversación:', error?.message || error));
        }
        this.cdr.detectChanges();
        this.scrollToEnd();
      },
      error: (error) => {
        this.running = false;
        this.question = question;
        this.runError = error?.error?.message || error?.message || 'El agente no pudo responder. Intenta de nuevo.';
        this.cdr.detectChanges();
      },
      complete: () => {
        this.running = false;
        this.pendingQuestion = '';
        this.cdr.detectChanges();
        this.scrollToEnd();
      },
    });
  }

  stop(): void {
    this.sub?.unsubscribe();
    this.running = false;
    this.question = this.pendingQuestion;
    this.pendingQuestion = '';
    this.cdr.detectChanges();
  }

  async clearConversation(): Promise<void> {
    if (!this.record || this.running) return;
    try {
      // Limpia la conversación de este plan; lo aprendido del código es de la HU y se olvida aparte.
      await this.agent.clearConversation(this.huKey, this.chatKey, this.record.notes);
      this.record = { ...this.record, history: [] };
    } catch (error: any) {
      this.runError = `No se pudo limpiar la conversación: ${error?.message || error}`;
    }
    this.cdr.detectChanges();
  }

  /** Escenarios completos que la propuesta elimina (piden una segunda confirmación). */
  deletedCases(proposal: HuScenarioProposal): string[] {
    return proposal.changes.filter((change) => change.kind === 'delete' && /^CP\d+$/.test(change.target)).map((change) => change.target);
  }

  async applyProposal(index: number, confirmed = false): Promise<void> {
    const turn = this.history[index];
    const proposal = turn?.proposal;
    if (!proposal?.cases || proposal.status !== 'pending' || !this.hu || this.applyingIndex !== null) return;
    if (!confirmed && this.deletedCases(proposal).length) {
      this.confirmIndex = index;
      this.cdr.detectChanges();
      return;
    }
    this.confirmIndex = null;
    if (!this.applyScenarios) { this.runError = 'Esta vista no permite aplicar cambios a la matriz.'; return; }
    // Si la matriz cambió desde la propuesta (edición manual u otra propuesta), aplicar pisaría esos cambios.
    if (scenariosSignature(this.hu.detailedTestCases || []) !== proposal.baseSignature) {
      this.setProposalStatus(index, 'expired');
      this.runError = 'La matriz cambió desde que el agente hizo la propuesta. Pídele de nuevo el cambio para que lo haga sobre la versión actual.';
      return;
    }
    this.applyingIndex = index;
    this.runError = null;
    this.cdr.detectChanges();
    try {
      const n = proposal.changes.length;
      const ok = await this.applyScenarios(proposal.cases.map((tc) => ({ ...tc, steps: tc.steps.map((s) => ({ ...s })) })),
        `Agente: ${n} cambio${n === 1 ? '' : 's'} aplicado${n === 1 ? '' : 's'} a la matriz`);
      if (ok) this.setProposalStatus(index, 'applied');
      else this.runError = 'No se pudo guardar la propuesta. La matriz quedó como estaba.';
    } catch (error: any) {
      this.runError = `No se pudo guardar la propuesta: ${error?.message || error}`;
    } finally {
      this.applyingIndex = null;
      this.cdr.detectChanges();
    }
  }

  cancelConfirm(): void {
    this.confirmIndex = null;
  }

  discardProposal(index: number): void {
    this.confirmIndex = null;
    if (this.history[index]?.proposal?.status === 'pending') this.setProposalStatus(index, 'discarded');
  }

  toggleDeep(): void {
    this.deep = !this.deep;
    try { localStorage.setItem(DEEP_KEY, this.deep ? '1' : '0'); } catch { /* sin almacenamiento: solo esta sesión */ }
  }

  statsLabel(stats?: HuAgentStats): string {
    if (!stats) return '';
    const secs = Math.max(1, Math.round((stats.durationMs || 0) / 1000));
    const parts = [stats.deep ? 'A fondo' : 'Rápida', `${stats.llmCalls} llamada${stats.llmCalls === 1 ? '' : 's'}`];
    if (stats.toolCalls) parts.push(`${stats.toolCalls} lectura${stats.toolCalls === 1 ? '' : 's'} de código`);
    const tokens = (stats.promptTokens || 0) + (stats.completionTokens || 0);
    if (tokens) parts.push(`${tokens.toLocaleString('es-CO')} tokens${stats.cachedTokens ? ` (${stats.cachedTokens.toLocaleString('es-CO')} en caché)` : ''}`);
    parts.push(`${secs} s`);
    return parts.join(' · ');
  }

  proposalStatusLabel(status: HuScenarioProposal['status']): string {
    return { pending: 'Pendiente', applied: 'Aplicada', discarded: 'Descartada', expired: 'Vencida' }[status] || status;
  }

  changeKindLabel(kind: ScenarioChange['kind']): string {
    return { add: 'Nuevo', update: 'Cambio', delete: 'Elimina' }[kind] || kind;
  }

  private setProposalStatus(index: number, status: HuScenarioProposal['status']): void {
    if (!this.record) return;
    const history = this.record.history.map((turn, i) => i === index && turn.proposal
      ? { ...turn, proposal: { ...turn.proposal, status, ...(status === 'pending' ? {} : { cases: undefined }) } }
      : turn);
    this.record = { ...this.record, history };
    this.agent.saveConversation(this.huKey, history, this.record.notes, this.chatKey)
      .catch((error) => console.warn('[HU_AGENT] No se guardó el estado de la propuesta:', error?.message || error));
    this.cdr.detectChanges();
  }

  async forgetNotes(): Promise<void> {
    if (!this.record || this.running) return;
    try {
      await this.agent.saveConversation(this.huKey, this.record.history, [], this.chatKey);
      this.record = { ...this.record, notes: [] };
      this.showNotes = false;
    } catch (error: any) {
      this.runError = `No se pudo olvidar lo aprendido: ${error?.message || error}`;
    }
    this.cdr.detectChanges();
  }

  html(text: string): string {
    let cached = this.htmlCache.get(text);
    if (!cached) {
      cached = renderAgentMarkdown(text);
      this.htmlCache.set(text, cached);
    }
    return cached;
  }

  private toAgentHu(hu: HUData): HuAgentHu {
    return {
      id: this.huKey,
      title: hu.title || '',
      description: hu.originalInput?.description || '',
      criteria: hu.originalInput?.acceptanceCriteria || '',
      scenarios: compactScenarios((hu.detailedTestCases || []) as any[]),
      cases: (hu.detailedTestCases || []).map((tc) => ({ ...tc, steps: (tc.steps || []).map((s) => ({ ...s })) })),
    };
  }

  private scrollToEnd(): void {
    setTimeout(() => {
      const el = this.scroller?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    }, 0);
  }
}

function readDeepPreference(): boolean {
  try {
    return localStorage.getItem(DEEP_KEY) !== '0';
  } catch {
    return true;
  }
}
