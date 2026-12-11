import { ChangeDetectionStrategy, Component, HostListener, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentModeService } from './agent-mode.service';
import { errorMessage } from './agent-runner';
import { AGENT_STEPS, AgentRun, AgentSettings } from './agent-mode.model';
import { BatchHuReport, batchReportMarkdown, buildHuReport, scrubText } from './agent-batch-report';
import { ToastService } from '../services/core/toast.service';

/** Único plan que el lote puede modificar. El 8113195 es solo lectura. */
export const BATCH_PLAN_ID = '7695070';
const MAX_BATCH = 15;
const STORAGE_KEY = 'agent-batch-v1';

type ItemStatus = 'pending' | 'running' | 'completed' | 'failed' | 'review';
interface BatchItem { huId: string; runId: string | null; status: ItemStatus; error: string | null; }
interface BatchState { planId: string; startedAt: string; finishedAt: string | null; items: BatchItem[]; }

export function parseHuIds(text: string): string[] {
  return Array.from(new Set(String(text || '').split(/[\s,;]+/).map((s) => s.trim()).filter((s) => /^\d{3,12}$/.test(s))));
}

const ICON: Record<ItemStatus, string> = { pending: '○', running: '⏳', completed: '✅', failed: '❌', review: '⚠️' };

/** Estados finales del lote: no se vuelven a correr al reanudar. */
const DONE: readonly ItemStatus[] = ['completed', 'failed', 'review'];

/**
 * Evaluación por lote: corre el agente completo, desatendido y en secuencia, sobre varias HU
 * (solo en el plan E2E) y arma un informe copiable. Reutiliza AgentModeService/AgentRunner:
 * el estado de cada corrida ya se guarda paso a paso, y el del lote en localStorage.
 */
@Component({
  selector: 'app-agent-batch',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: block; }
    .batch { display: grid; gap: 12px; }
    textarea { width: 100%; box-sizing: border-box; min-height: 110px; font-size: 1rem; }
    .big { min-height: 48px; font-size: 1rem; width: 100%; }
    .row { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border: 1px solid #e2e8f0; border-radius: 10px; }
    .row.cur { border-color: #2563eb; background: #eff6ff; }
    .row .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .bar { height: 10px; background: #e2e8f0; border-radius: 6px; overflow: hidden; }
    .bar span { display: block; height: 100%; background: #2563eb; transition: width .3s; }
    pre.report { white-space: pre-wrap; word-break: break-word; font-size: .78rem; max-height: 340px; overflow: auto; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px; margin: 0; }
    .btns { display: grid; gap: 8px; grid-template-columns: 1fr; }
    @media (min-width: 640px) { .btns { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); } .big { width: auto; } }
    .warn { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; border-radius: 8px; padding: 8px 12px; margin: 0; }
  `],
  template: `
    <section class="card batch" aria-labelledby="batch-title">
      <h2 id="batch-title">Evaluación por lote</h2>
      <p class="muted small">Pega varias HU (una por línea o separadas por coma). El agente corre completo, sin pedir nada, sobre cada una en el plan {{ planId }} (el 8113195 es solo lectura y no se toca). Si el juez queda bajo el puntaje mínimo o hay escenarios que no cubren ningún criterio, esa HU no se publica: queda en «Requiere revisión» y el lote sigue con la siguiente.</p>

      @if (!state()) {
        <textarea [(ngModel)]="idsText" aria-label="IDs de HU" inputmode="numeric" placeholder="8106873&#10;8106874&#10;8106875"></textarea>
        <p class="muted small">{{ parsed().length }} HU válidas (máx. {{ max }}).</p>
        <button type="button" class="btn btn-primary big" (click)="start()" [disabled]="!parsed().length || parsed().length > max || running()">Evaluar lote</button>
      } @else {
        <div class="bar" role="progressbar" aria-label="Avance del lote" [attr.aria-valuenow]="doneCount()" [attr.aria-valuemax]="state()!.items.length"><span [style.width.%]="percent()"></span></div>
        <p class="small" role="status">
          @if (running()) { <strong>Corriendo:</strong> HU {{ currentHu() }} · paso {{ stepNow() }} · {{ doneCount() }} de {{ state()!.items.length }} HU terminadas }
          @else if (finished()) { <strong>Lote terminado.</strong> {{ doneCount() }} de {{ state()!.items.length }} HU. }
          @else { <strong>En pausa.</strong> {{ doneCount() }} de {{ state()!.items.length }} HU terminadas. }
        </p>
        @if (running()) { <p class="warn small">Puedes cambiar de app: al volver, el lote continúa solo. No cierres la pestaña.</p> }

        <div style="display:grid;gap:6px">
          @for (item of state()!.items; track item.huId) {
            <div class="row" [class.cur]="item.status === 'running'">
              <span aria-hidden="true">{{ icon(item.status) }}</span>
              <span class="grow"><strong>HU {{ item.huId }}</strong>@if (item.error) { <span class="muted small"> · {{ item.error }}</span> }</span>
            </div>
          }
        </div>

        <div class="btns">
          @if (running()) {
            <button type="button" class="btn btn-ghost big" (click)="pause()">Pausar tras el paso actual</button>
          } @else if (!finished()) {
            <button type="button" class="btn btn-primary big" (click)="resume()">Reanudar lote</button>
          }
          @if (!running()) { <button type="button" class="btn btn-ghost big" (click)="discard()">{{ finished() ? 'Nuevo lote' : 'Descartar lote' }}</button> }
        </div>

        @if (report()) {
          <h3 style="margin:0;font-size:1rem">Informe</h3>
          <div class="btns">
            <button type="button" class="btn btn-primary big" (click)="copy()">Copiar informe</button>
            <button type="button" class="btn btn-ghost big" (click)="download()">Descargar (.md)</button>
          </div>
          <pre class="report" tabindex="0">{{ report() }}</pre>
        }
      }
    </section>
  `,
})
export class AgentBatchComponent implements OnInit {
  readonly settings = input.required<AgentSettings>();
  private readonly service = inject(AgentModeService);
  private readonly toast = inject(ToastService);

  readonly planId = BATCH_PLAN_ID;
  readonly max = MAX_BATCH;
  idsText = '';
  readonly state = signal<BatchState | null>(null);
  readonly running = signal(false);
  readonly stepNow = signal('');
  readonly report = signal('');
  readonly currentHu = computed(() => this.state()?.items.find((i) => i.status === 'running')?.huId || '');
  readonly doneCount = computed(() => this.state()?.items.filter((i) => DONE.includes(i.status)).length || 0);
  readonly percent = computed(() => {
    const total = this.state()?.items.length || 1;
    return Math.round((this.doneCount() / total) * 100);
  });
  readonly finished = computed(() => !!this.state() && this.doneCount() === this.state()!.items.length);
  readonly parsed = () => parseHuIds(this.idsText);

  private cancelled = false;
  private wakeLock: { release(): Promise<void> } | null = null;

  ngOnInit(): void {
    const saved = this.load();
    if (saved) {
      this.state.set(saved);
      void this.refreshReport();
    }
  }

  icon(status: ItemStatus): string { return ICON[status]; }

  /** Al volver a la pestaña, si el lote quedó a medias lo retoma solo. */
  @HostListener('document:visibilitychange')
  onVisible(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible' && this.state() && !this.running() && !this.finished() && !this.cancelled && this.startedHere) {
      void this.resume();
    }
  }
  private startedHere = false;

  async start(): Promise<void> {
    const ids = this.parsed();
    if (!ids.length || ids.length > MAX_BATCH || this.running()) return;
    const state: BatchState = {
      planId: BATCH_PLAN_ID, startedAt: new Date().toISOString(), finishedAt: null,
      items: ids.map((huId) => ({ huId, runId: null, status: 'pending', error: null })),
    };
    this.state.set(state);
    this.report.set('');
    this.save();
    await this.resume();
  }

  async resume(): Promise<void> {
    const state = this.state();
    if (!state || this.running()) return;
    this.cancelled = false;
    this.startedHere = true;
    this.running.set(true);
    await this.acquireWakeLock();
    try {
      for (const item of state.items) {
        if (DONE.includes(item.status)) continue;
        if (this.cancelled) break;
        await this.runItem(item);
        this.save();
        await this.refreshReport();
      }
      if (this.finished()) { state.finishedAt = new Date().toISOString(); this.save(); }
    } finally {
      this.running.set(false);
      this.stepNow.set('');
      this.touch();
      await this.releaseWakeLock();
      await this.refreshReport();
    }
  }

  pause(): void {
    this.cancelled = true;
    this.toast.info('El lote se pausa al terminar el paso actual.');
  }

  discard(): void {
    if (this.running()) return;
    this.state.set(null);
    this.report.set('');
    this.startedHere = false;
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* sin almacenamiento */ }
  }

  async copy(): Promise<void> {
    const text = this.report();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Respaldo para celulares/HTTP sin Clipboard API.
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      if (!ok) { this.toast.error('No se pudo copiar: mantén presionado el informe y elige Copiar.'); return; }
    }
    this.toast.success('Informe copiado. Pégalo en el chat.');
  }

  download(): void {
    const blob = new Blob([this.report()], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `informe-agente-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------------------------------------------------------------------------

  /** Una HU: crea o retoma su corrida y la empuja hasta terminar o hasta que requiera revisión. */
  private async runItem(item: BatchItem): Promise<void> {
    item.status = 'running';
    item.error = null;
    this.touch();
    try {
      let run: AgentRun;
      if (item.runId) {
        run = await this.service.getRun(item.runId);
      } else {
        run = await this.service.createRun({ huId: item.huId, azurePlanId: BATCH_PLAN_ID, mode: 'unattended' });
        item.runId = run.id;
        this.save();
      }
      const runner = this.service.createRunner({
        onChange: (r) => this.stepNow.set(this.stepText(r)),
        isCancelled: () => this.cancelled,
      });
      await runner.run(run, this.settings());
      if (run.status === 'waiting_approval') {
        // En desatendido el runner solo se detiene aquí si el juez quedó bajo el mínimo o falta un criterio:
        // el lote no aprueba ni publica eso; lo deja para revisión manual y sigue con la siguiente HU.
        const judge = run.context.judge;
        const min = this.settings().autoApproveThreshold || 85;
        const missing = judge?.uncovered?.length ? ` · sin cubrir: ${judge.uncovered.join(', ')}` : '';
        const outside = judge?.outOfScope?.length ? ` · ${judge.outOfScope.length} escenario(s) fuera de los criterios` : '';
        item.status = 'review';
        item.error = `Requiere revisión: juez ${judge?.score ?? '—'}/100 (mínimo ${min})${missing}${outside}. No se publicó.`;
      }
      else if (run.status === 'completed') item.status = 'completed';
      else if (run.status === 'failed') { item.status = 'failed'; item.error = scrubText(run.error || 'Error', 120); }
      else item.status = 'pending'; // pausada: se retoma
    } catch (error) {
      item.status = 'failed';
      item.error = scrubText(errorMessage(error), 120);
    }
    this.touch();
  }

  private stepText(run: AgentRun): string {
    const idx = AGENT_STEPS.findIndex((s) => s.key === run.currentStep);
    return idx < 0 ? '…' : `${AGENT_STEPS[idx].label} (${idx + 1}/${AGENT_STEPS.length})`;
  }

  private async refreshReport(): Promise<void> {
    const state = this.state();
    if (!state) return;
    const items: BatchHuReport[] = [];
    for (const item of state.items) {
      let run: AgentRun | null = null;
      if (item.runId) { try { run = await this.service.getRun(item.runId); } catch { /* corrida borrada */ } }
      items.push(buildHuReport(item.huId, run, item.error));
    }
    this.report.set(batchReportMarkdown({ planId: state.planId, startedAt: state.startedAt, items }));
  }

  private touch(): void { this.state.update((s) => (s ? { ...s, items: [...s.items] } : s)); }

  private save(): void {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state())); } catch { /* sin almacenamiento */ }
  }

  private load(): BatchState | null {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
      const s = raw ? (JSON.parse(raw) as BatchState) : null;
      if (!s || s.planId !== BATCH_PLAN_ID || !Array.isArray(s.items)) return null;
      s.items.forEach((i) => { if (i.status === 'running') i.status = 'pending'; });
      return s;
    } catch { return null; }
  }

  private async acquireWakeLock(): Promise<void> {
    try { this.wakeLock = await (navigator as any).wakeLock?.request('screen') || null; } catch { this.wakeLock = null; }
  }
  private async releaseWakeLock(): Promise<void> {
    try { await this.wakeLock?.release(); } catch { /* ya liberado */ }
    this.wakeLock = null;
  }
}
