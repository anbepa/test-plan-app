import {
  ChangeDetectionStrategy, Component, ElementRef, PLATFORM_ID, computed, effect, inject, input, output, viewChild,
} from '@angular/core';
import { DatePipe, isPlatformBrowser } from '@angular/common';
import { AGENT_STEPS, AgentRun, AgentStepKey, AgentStepStatus } from './agent-mode.model';
import { buildPlanDescriptionHtml, impactLabel, probabilityLabel, riskSentence } from './agent-plan';

const STATUS_LABEL: Record<AgentStepStatus, string> = {
  pending: 'Pendiente', running: 'En curso', done: 'Listo', failed: 'Error', skipped: 'Omitido', waiting: 'Esperando',
};

/**
 * Detalle de un paso del Modo agente en un diálogo modal nativo (<dialog> + showModal):
 * el navegador atrapa el foco y deja inerte el resto de la página. Escape y clic fuera
 * cierran; ← / → (o los botones) recorren los pasos sin cerrar; al cerrar el foco vuelve
 * al nodo que lo abrió.
 */
@Component({
  selector: 'app-agent-step-dialog',
  standalone: true,
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #dlg class="dlg" [class.dlg-wide]="stepKey() === 'approval'" aria-labelledby="step-dlg-title" aria-describedby="step-dlg-desc"
            (cancel)="onCancel($event)" (click)="onBackdrop($event)" (keydown)="onKey($event)">
      @if (stepKey() && step(); as s) {
        <div class="dlg-body">
          <header class="dlg-head">
            <span class="dlg-index" aria-hidden="true">{{ index() + 1 }}</span>
            <div class="dlg-titles">
              <h2 id="step-dlg-title">{{ def()?.label }}</h2>
              <p id="step-dlg-desc" class="muted">{{ def()?.description }}</p>
            </div>
            <span [class]="'pill pill-' + s.status">{{ statusLabel(s.status) }}</span>
            <button type="button" class="icon-btn" (click)="close()" aria-label="Cerrar detalle">✕</button>
          </header>

          <div class="dlg-content">
            @if (s.key !== 'approval') {
            <dl class="meta">
              <div><dt>Paso</dt><dd>{{ index() + 1 }} de {{ total }}</dd></div>
              @if (s.startedAt) { <div><dt>Inicio</dt><dd>{{ s.startedAt | date:'dd/MM HH:mm:ss' }}</dd></div> }
              @if (s.finishedAt) { <div><dt>Fin</dt><dd>{{ s.finishedAt | date:'dd/MM HH:mm:ss' }}</dd></div> }
              @if (duration()) { <div><dt>Duración</dt><dd>{{ duration() }}</dd></div> }
              @if (s.attempt > 1) { <div><dt>Intento</dt><dd>{{ s.attempt }}</dd></div> }
            </dl>
            }

            @if (s.error) { <div class="box box-error" role="alert"><strong>Error:</strong> {{ s.error }}</div> }
            @if (s.summary && s.key !== 'approval') { <div class="box"><strong>Resultado:</strong> {{ s.summary }}</div> }
            @if (s.status === 'pending') { <p class="muted">Este paso todavía no se ha ejecutado.</p> }

            @switch (s.key) {
              @case ('hu') {
                @if (ctx().hu; as hu) {
                  <section class="sec"><h3>Entrada · HU {{ hu.id }}</h3>
                    <p><strong>{{ hu.title }}</strong>{{ hu.sprint ? ' · ' + hu.sprint : '' }}</p>
                    @if (hu.description) { <pre class="text">{{ hu.description }}</pre> }
                    @if (hu.acceptanceCriteria) { <h4>Criterios de aceptación</h4><pre class="text">{{ hu.acceptanceCriteria }}</pre> }
                  </section>
                }
              }
              @case ('criteria') {
                @if (ctx().criteria) { <section class="sec"><h3>Criterios interpretados</h3><pre class="text">{{ ctx().criteria }}</pre></section> }
                @if (ctx().criteriaDoubts?.length) {
                  <section class="sec"><h3>Dudas para el funcional</h3>
                    <ul class="list">@for (d of ctx().criteriaDoubts; track $index) { <li><strong>{{ d.id }}</strong> · {{ d.question }}</li> }</ul>
                    <p class="muted small">Si el código no las resuelve, quedan en las precondiciones del escenario afectado y en «Supuestos» del plan.</p>
                  </section>
                }
              }
              @case ('code') {
                @if (ctx().codeFiles?.length) {
                  <section class="sec"><h3>Archivos leídos ({{ ctx().codeFiles?.length }})</h3>
                    <ul class="list mono">@for (f of ctx().codeFiles; track $index) { <li>{{ f }}</li> }</ul></section>
                }
                @if (ctx().codeContext) { <section class="sec"><h3>Contexto de código</h3><pre class="text">{{ ctx().codeContext }}</pre></section> }
              }
              @case ('sections') {
                @if (ctx().sections; as sec) {
                  <section class="sec"><h3>Secciones generales</h3>
                    @for (item of sectionItems(); track item.label) {
                      @if (item.value) { <h4>{{ item.label }}</h4><pre class="text">{{ item.value }}</pre> }
                    }
                  </section>
                }
              }
              @case ('publish') {
                @if (ctx().plan; as p) {
                  <section class="sec"><h3>Plan de Azure</h3>
                    <dl class="meta"><div><dt>ID</dt><dd>{{ p.planId }}</dd></div><div><dt>Título</dt><dd>{{ p.title }}</dd></div>
                      <div><dt>Estado</dt><dd>{{ p.state }}</dd></div><div><dt>Área</dt><dd>{{ p.areaPath }}</dd></div></dl>
                    @if (p.url) { <a class="btn btn-ghost" [href]="p.url" target="_blank" rel="noopener">Abrir plan en Azure ↗</a> }
                  </section>
                }
                @if (ctx().publish; as pub) {
                  <section class="sec"><h3>Publicado</h3>
                    <p><strong>{{ pub.title }}</strong>{{ pub.rev ? ' · rev ' + pub.rev : '' }}</p>
                    @if (fieldEntries().length) {
                      <dl class="meta">@for (f of fieldEntries(); track f[0]) { <div><dt>{{ f[0] }}</dt><dd>{{ f[1] }}</dd></div> }</dl>
                    }
                  </section>
                }
              }
            }

            @if (s.key === 'judge' && ctx().judge; as j) {
              <section class="sec"><h3>Cobertura: {{ j.score }}/100</h3>
                <div class="score" aria-hidden="true"><span [style.width.%]="j.score"></span></div>
                @if (j.rounds?.length) {
                  <p class="muted">{{ j.rounds!.length - 1 }} vuelta(s) de corrección{{ j.stopReason ? ' · ' + j.stopReason : '' }}</p>
                  <ol class="list">@for (r of j.rounds; track r.round) {
                    <li><strong>{{ r.round === 0 ? 'Evaluación inicial' : 'Vuelta ' + r.round }}:</strong> {{ r.score }}/100
                      @if (r.added) { · +{{ r.added }} escenario(s) }
                      @if (r.removed) { · −{{ r.removed }} duplicado(s) }
                      @if (r.fixed) { · {{ r.fixed }} escenario(s) reescrito(s) }
                      @if (r.uncovered.length) { · sin cubrir: {{ r.uncovered.join(', ') }} } @else { · cobertura completa }
                    </li>
                  }</ol>
                }
                @if (j.coverage?.length) {
                  <p class="muted"><strong>Por criterio (contado en código):</strong>
                    @for (c of j.coverage; track c.id) { <span style="white-space:nowrap">{{ c.id }} +{{ c.positivos }}/−{{ c.negativos }}@if (c.sinTipo) { ({{ c.sinTipo }} sin tipo) }@if (!c.positivos && !c.negativos && !c.sinTipo) { sin escenario }</span>@if (!$last) { · } }
                  </p>
                }
                @if (j.repaired) { <p class="muted">Se agregaron {{ j.repaired }} escenario(s) para completar cobertura.</p> }
                @if (j.uncovered.length) { <p class="box box-warn">Sin cubrir: {{ j.uncovered.join(', ') }}</p> }
                @if (j.outOfScope?.length) { <p class="box box-warn">No cubren ningún criterio de la HU (no se aprueban solos): {{ j.outOfScope!.join(' · ') }}</p> }
                @if (j.issues.length) { <ul class="list">@for (i of j.issues; track $index) { <li>{{ i }}</li> }</ul> }
              </section>
            }

            @if (s.key === 'approval') {
              <!-- Tabla de escenarios (la pone la pantalla del agente): editable si espera aprobación, solo lectura después. -->
              <ng-content />
            } @else if ((s.key === 'scenarios' || s.key === 'judge') && ctx().scenarios?.length) {
              <section class="sec"><h3>Escenarios ({{ ctx().scenarios?.length }})</h3>
                @for (sc of ctx().scenarios; track sc.id) {
                  <details class="scn">
                    <summary>
                      <span class="scn-title">{{ sc.title }}</span>
                      <span [class]="'pill pill-' + (sc.decision === 'approved' ? 'done' : sc.decision === 'rejected' ? 'failed' : 'pending')">
                        {{ sc.decision === 'approved' ? 'Aprobado' : sc.decision === 'rejected' ? 'Rechazado' : 'Sin decisión' }}</span>
                    </summary>
                    @if (sc.coveredCriteria.length) { <p class="tags">@for (c of sc.coveredCriteria; track c) { <span class="tag">{{ c }}</span> }</p> }
                    @if (sc.preconditions) { <h4>Precondiciones</h4><p>{{ sc.preconditions }}</p> }
                    <h4>Pasos</h4>
                    <ol class="list">@for (st of sc.steps; track $index) { <li>{{ st.accion }}</li> }</ol>
                    <h4>Resultado esperado</h4><p>{{ sc.expectedResults }}</p>
                  </details>
                }
              </section>
            }

            @if (s.key === 'risks' && ctx().risks?.length) {
              <!-- Misma estructura que "Riesgos del Plan" del modo manual -->
              <section class="sec"><h3>Riesgos ({{ ctx().risks?.length }})</h3>
                @if (ctx().riskSync; as rs) {
                  <p class="box">{{ rs.created }} riesgo(s) creados en el plugin de Riesgos del plan{{ rs.skipped ? ' · ' + rs.skipped + ' ya existían' : '' }}.</p>
                }
                @for (r of ctx().risks; track $index; let i = $index) {
                  <article class="risk-card" [attr.aria-label]="'Riesgo ' + (i + 1)">
                    <h4 class="risk-subtitle">Riesgo {{ i + 1 }} · Descripción del riesgo</h4>
                    <div class="risk-grid risk-grid-3">
                      <div class="risk-field"><span class="risk-label">Probabilidad de:</span><p>{{ r.probabilidadDe }}</p></div>
                      <div class="risk-field"><span class="risk-label">Puede ocurrir:</span><p>{{ r.puedeOcurrir }}</p></div>
                      <div class="risk-field"><span class="risk-label">Lo que podría ocasionar:</span><p>{{ r.loQuePodriaOcasionar }}</p></div>
                    </div>
                    <h4 class="risk-subtitle">Clasificación del riesgo</h4>
                    <div class="risk-grid risk-grid-2">
                      <div class="risk-field"><span class="risk-label">Impacto</span><p>{{ impact(r.impactLevel) }}</p></div>
                      <div class="risk-field"><span class="risk-label">Probabilidad</span><p>{{ probability(r.probabilityLevel) }}</p></div>
                    </div>
                    <h4 class="risk-subtitle">Plan de mitigación</h4>
                    <div class="risk-grid risk-grid-2">
                      <div class="risk-field"><span class="risk-label">Escenarios positivos</span>
                        <ol class="list">@for (x of r.positiveScenarios; track $index) { <li>{{ x }}</li> }</ol></div>
                      <div class="risk-field"><span class="risk-label">Escenarios alternos</span>
                        <ol class="list">@for (x of r.alternateScenarios; track $index) { <li>{{ x }}</li> }</ol></div>
                    </div>
                  </article>
                }
                <button type="button" class="btn btn-ghost" (click)="copyRisks.emit()">Copiar riesgos</button>
              </section>
            }

            @if ((s.key === 'publish' || s.key === 'verify' || s.key === 'sections') && previewHtml()) {
              <details class="sec"><summary>Ver el plan que se publica</summary><div class="preview" [innerHTML]="previewHtml()"></div></details>
            }

            @if (s.log.length) {
              <details class="sec" [open]="s.status === 'failed' || s.status === 'running'">
                <summary>Registro de Copilot ({{ s.log.length }})</summary>
                <ol class="log">@for (line of s.log; track $index) { <li>{{ line }}</li> }</ol>
              </details>
            }
          </div>

          <footer class="dlg-foot">
            <button type="button" class="btn btn-ghost" (click)="go(-1)" [disabled]="index() === 0" aria-label="Paso anterior del agente">← Paso anterior</button>
            <span class="muted hint">Pasos del agente (← →)</span>
            @if (canRetry()) {
              <button type="button" class="btn btn-ghost" (click)="retry.emit(s.key); close()">Repetir desde aquí</button>
            }
            <button type="button" class="btn btn-ghost" (click)="go(1)" [disabled]="index() === total - 1" aria-label="Paso siguiente del agente">Paso siguiente →</button>
          </footer>
        </div>
      }
    </dialog>
  `,
  styles: [`
    .dlg { margin: auto; inset: 0; padding: 0; border: none; border-radius: 14px; width: min(760px, calc(100vw - 32px)); max-height: min(86vh, 900px);
      box-shadow: 0 20px 50px rgba(15,23,42,.35); color: #0f172a; font: 14px/1.45 system-ui, sans-serif; overflow: hidden; }
    .dlg.dlg-wide { width: min(1320px, calc(100vw - 32px)); max-height: 94vh; }
    .dlg::backdrop { background: rgba(15,23,42,.55); }
    .dlg[open] { display: flex; animation: pop .16s ease-out; }
    @keyframes pop { from { opacity: 0; transform: translateY(8px) scale(.98); } }
    @media (prefers-reduced-motion: reduce) { .dlg[open] { animation: none; } }
    .dlg-body { display: flex; flex-direction: column; width: 100%; max-height: inherit; }
    .dlg-head { display: flex; align-items: flex-start; gap: 12px; padding: 16px 18px; border-bottom: 1px solid #e2e8f0; }
    .dlg-index { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: #e2e8f0; font-weight: 600; }
    .dlg-titles { flex: 1; min-width: 0; }
    .dlg-titles h2 { margin: 0; font-size: 1.15rem; }
    .dlg-titles p { margin: 2px 0 0; }
    .dlg-content { flex: 1; overflow: auto; padding: 16px 18px; display: grid; gap: 14px; align-content: start; overscroll-behavior: contain; }
    .dlg-foot { display: flex; align-items: center; gap: 8px; padding: 12px 18px; border-top: 1px solid #e2e8f0; background: #f8fafc; }
    .dlg-foot .hint { flex: 1; text-align: center; font-size: 12px; }
    .muted { color: #64748b; }
    .icon-btn { all: unset; cursor: pointer; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; color: #475569; }
    .icon-btn:hover { background: #f1f5f9; }
    .icon-btn:focus-visible, .btn:focus-visible, summary:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 6px 14px; border-radius: 8px;
      border: 1px solid #cbd5e1; background: #fff; color: #0f172a; cursor: pointer; font: inherit; text-decoration: none; justify-self: start; }
    .btn:hover:not(:disabled) { background: #f1f5f9; }
    .btn:disabled { opacity: .45; cursor: not-allowed; }
    .btn-primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    .btn-primary:hover:not(:disabled) { background: #1d4ed8; }
    .pill { flex: none; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #e2e8f0; color: #334155; white-space: nowrap; }
    .pill-done { background: #dcfce7; color: #166534; } .pill-failed { background: #fee2e2; color: #991b1b; }
    .pill-running { background: #dbeafe; color: #1e40af; } .pill-waiting { background: #fef3c7; color: #92400e; }
    .meta { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0; }
    .meta dt { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #64748b; }
    .meta dd { margin: 0; font-weight: 500; word-break: break-word; }
    .box { padding: 10px 12px; border-radius: 8px; background: #f1f5f9; margin: 0; }
    .box-error { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
    .box-warn { background: #fffbeb; color: #92400e; border: 1px solid #fde68a; }
    .sec { display: grid; gap: 8px; }
    .sec h3 { margin: 0; font-size: .95rem; }
    .sec h4 { margin: 6px 0 0; font-size: .8rem; text-transform: uppercase; letter-spacing: .04em; color: #475569; }
    .sec p { margin: 0; }
    .sec > summary, .scn > summary { cursor: pointer; font-weight: 600; color: #1d4ed8; }
    .text { margin: 0; white-space: pre-wrap; word-break: break-word; font: inherit; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px; max-height: 260px; overflow: auto; }
    .list { margin: 0; padding-left: 20px; display: grid; gap: 4px; }
    .mono { font-family: ui-monospace, monospace; font-size: 12px; }
    .log { margin: 6px 0 0; padding: 8px 8px 8px 30px; background: #0f172a; color: #e2e8f0; border-radius: 8px; max-height: 260px; overflow: auto; font: 12px/1.5 ui-monospace, monospace; }
    .score { height: 8px; border-radius: 99px; background: #e2e8f0; overflow: hidden; }
    .score span { display: block; height: 100%; background: #16a34a; }
    .scn { border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; }
    .scn > summary { display: flex; align-items: center; gap: 8px; list-style: none; color: #0f172a; font-weight: 500; }
    .scn > summary::before { content: '▸'; color: #64748b; } .scn[open] > summary::before { content: '▾'; }
    .scn-title { flex: 1; }
    .scn[open] { display: grid; gap: 6px; }
    .tags { display: flex; flex-wrap: wrap; gap: 4px; }
    .tag { font-size: 11px; padding: 2px 6px; border-radius: 6px; background: #e0e7ff; color: #3730a3; }
    .risk-card { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; display: grid; gap: 8px; background: #fff; }
    .risk-subtitle { margin: 4px 0 0; font-size: .75rem; letter-spacing: .06em; text-transform: uppercase; color: #1e3a8a; font-weight: 700; }
    .risk-grid { display: grid; gap: 10px; }
    .risk-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .risk-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .risk-field { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; min-width: 0; }
    .risk-field p { margin: 2px 0 0; word-break: break-word; }
    .risk-label { font-size: 12px; font-weight: 600; color: #475569; }
    .preview { margin-top: 8px; padding: 12px; border: 1px solid #e2e8f0; border-radius: 8px; max-height: 360px; overflow: auto; }
    @media (max-width: 640px) {
      .dlg { width: 100vw; max-width: 100vw; max-height: 92vh; margin: auto 0 0; border-radius: 16px 16px 0 0; }
      .dlg-head, .dlg-content, .dlg-foot { padding-left: 14px; padding-right: 14px; }
      .risk-grid-3, .risk-grid-2 { grid-template-columns: 1fr; }
      .dlg-foot { flex-wrap: wrap; } .dlg-foot .hint { display: none; }
      .dlg-foot .btn { flex: 1; }
    }
  `],
})
export class AgentStepDialogComponent {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly dlg = viewChild<ElementRef<HTMLDialogElement>>('dlg');
  private returnFocus: HTMLElement | null = null;

  readonly run = input.required<AgentRun>();
  readonly stepKey = input<AgentStepKey | null>(null);
  readonly canRetryStep = input(false);
  readonly navigate = output<AgentStepKey>();
  readonly closed = output<void>();
  readonly retry = output<AgentStepKey>();
  readonly copyRisks = output<void>();

  readonly total = AGENT_STEPS.length;
  readonly index = computed(() => AGENT_STEPS.findIndex((s) => s.key === this.stepKey()));
  readonly def = computed(() => AGENT_STEPS[this.index()] || null);
  readonly step = computed(() => this.run().steps.find((s) => s.key === this.stepKey()) || null);
  readonly ctx = computed(() => this.run().context);
  readonly canRetry = computed(() => {
    const s = this.step();
    return this.canRetryStep() && !!s && ['done', 'failed', 'skipped'].includes(s.status);
  });
  readonly duration = computed(() => {
    const s = this.step();
    if (!s?.startedAt || !s.finishedAt) return '';
    const sec = Math.max(0, Math.round((Date.parse(s.finishedAt) - Date.parse(s.startedAt)) / 1000));
    return sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`;
  });
  readonly sectionItems = computed(() => {
    const s = this.ctx().sections;
    return s ? [
      { label: 'Título del plan', value: s.planTitle }, { label: 'Repositorio', value: s.repositoryLink },
      { label: 'Equipo', value: s.teamContent }, { label: 'Fuera de alcance', value: s.outOfScope },
      { label: 'Estrategia', value: s.strategy }, { label: 'Limitaciones', value: s.limitations },
      { label: 'Supuestos', value: s.assumptions },
    ] : [];
  });
  readonly fieldEntries = computed(() => Object.entries(this.ctx().publish?.fields || {}));
  readonly previewHtml = computed(() => {
    try { return this.ctx().hu ? buildPlanDescriptionHtml(this.ctx()) : ''; } catch { return ''; }
  });

  readonly riskText = riskSentence;
  readonly impact = impactLabel;
  readonly probability = probabilityLabel;

  constructor() {
    effect(() => {
      const el = this.dlg()?.nativeElement;
      const open = !!this.stepKey();
      if (!this.isBrowser || !el) return;
      if (open && !el.open) {
        this.returnFocus = document.activeElement as HTMLElement | null;
        el.showModal();
        document.documentElement.style.overflow = 'hidden';
      } else if (!open && el.open) {
        el.close();
      }
      if (open) queueMicrotask(() => el.querySelector<HTMLElement>('.icon-btn')?.focus());
    });
  }

  statusLabel(status: AgentStepStatus): string {
    return STATUS_LABEL[status] || status;
  }

  go(delta: number): void {
    const next = AGENT_STEPS[this.index() + delta];
    if (next) this.navigate.emit(next.key);
  }

  close(): void {
    const el = this.dlg()?.nativeElement;
    if (el?.open) el.close();
    document.documentElement.style.overflow = '';
    this.closed.emit();
    const target = this.returnFocus;
    this.returnFocus = null;
    setTimeout(() => (target?.isConnected ? target : document.querySelector<HTMLElement>(`[data-step="${this.stepKey() ?? ''}"]`))?.focus());
  }

  onCancel(event: Event): void {
    event.preventDefault(); // Escape: cerramos nosotros para devolver el foco.
    this.close();
  }

  /** Clic en el fondo: el evento llega al propio <dialog> (el contenido lo cubre todo). */
  onBackdrop(event: MouseEvent): void {
    if (event.target === this.dlg()?.nativeElement) this.close();
  }

  onKey(event: KeyboardEvent): void {
    const tag = (event.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); this.go(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); this.go(1); }
  }
}
