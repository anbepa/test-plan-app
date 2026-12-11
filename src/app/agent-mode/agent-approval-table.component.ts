import { ChangeDetectionStrategy, Component, ElementRef, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentScenario } from './agent-mode.model';

/**
 * Tabla de aprobación de escenarios del Modo agente. Mismas columnas que la vista de
 * edición del modo manual (ID Caso, Escenario, Precondiciones, Paso a Paso, Resultado
 * Esperado, Acciones) pero compacta: scroll interno, edición en la propia fila y, en
 * celular, tarjetas. Ver / editar / agregar / eliminar + aprobar o rechazar por fila.
 * Muta los escenarios recibidos (como el resto del flujo de aprobación) y avisa con `changed`.
 */
@Component({
  selector: 'app-agent-approval-table',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!readonly()) {
    <div class="bar">
      <span class="muted">{{ scenarios().length }} caso(s) · revisa y decide cada uno</span>
      <button type="button" class="btn" (click)="add()">+ Agregar caso</button>
    </div>
    }

    <div class="cards" role="list" aria-label="Escenarios a aprobar">
      @for (sc of scenarios(); track sc.id; let i = $index) {
        <article role="listitem" class="card" [attr.id]="'scn-' + sc.id" [class.is-rejected]="sc.decision === 'rejected'"
                 [class.is-approved]="sc.decision === 'approved'" [class.is-editing]="editing() === sc.id">
          <header class="card-head">
            <span class="cid">CP{{ i + 1 }}</span>
            <span [class]="'pill pill-' + pillOf(sc)">{{ label(sc) }}</span>
            @if (editing() === sc.id && !readonly()) {
              <textarea class="title-edit" rows="2" [(ngModel)]="sc.title" aria-label="Título del escenario" (ngModelChange)="changed.emit()"></textarea>
            } @else {
              <h4 class="t">{{ sc.title || 'Sin título' }}</h4>
            }
            <span class="crit">
              @for (c of sc.coveredCriteria; track c) { <span class="tag">{{ c }}</span> }
              @if (!sc.coveredCriteria.length) { <span class="tag tag-warn" title="No declara qué criterio cubre">Sin criterio</span> }
            </span>
          </header>

          @if (notesFor(i + 1); as ns) {
            @if (ns.length) {
              <ul class="notes" aria-label="Observaciones del juez para este caso">
                @for (n of ns; track $index) { <li>{{ n }}</li> }
              </ul>
            }
          }

          <div class="cols">
            <section><h5>Precondiciones</h5>
              @if (editing() === sc.id && !readonly()) {
                <textarea rows="5" [(ngModel)]="sc.preconditions" aria-label="Precondiciones" (ngModelChange)="changed.emit()"></textarea>
              } @else { <p>{{ sc.preconditions || '—' }}</p> }
            </section>
            <section><h5>Paso a paso</h5>
              @if (editing() === sc.id && !readonly()) {
                <textarea rows="8" [ngModel]="stepsText(sc)" (ngModelChange)="setSteps(sc, $event)" aria-label="Pasos, uno por línea" placeholder="Un paso por línea"></textarea>
              } @else { <ol>@for (st of sc.steps; track $index) { <li>{{ st.accion }}</li> }</ol> }
            </section>
            <section><h5>Resultado esperado</h5>
              @if (editing() === sc.id && !readonly()) {
                <textarea rows="8" [(ngModel)]="sc.expectedResults" aria-label="Resultado esperado" (ngModelChange)="changed.emit()"></textarea>
              } @else { <p class="exp">{{ sc.expectedResults }}</p> }
            </section>
          </div>

          @if (!readonly()) {
            <footer class="card-actions">
              @if (editing() === sc.id) {
                <button type="button" class="btn btn-solid" (click)="editing.set(null)">Listo</button>
              } @else if (confirmDelete() === sc.id) {
                <span class="confirm">¿Eliminar este caso?</span>
                <button type="button" class="btn btn-danger" (click)="remove(sc)">Sí, eliminar</button>
                <button type="button" class="btn" (click)="confirmDelete.set(null)">Cancelar</button>
              } @else {
                <button type="button" class="btn btn-ok" [class.on]="sc.decision === 'approved'" (click)="decide(sc, 'approved')" [attr.aria-pressed]="sc.decision === 'approved'">✓ Aprobar</button>
                <button type="button" class="btn btn-no" [class.on]="sc.decision === 'rejected'" (click)="decide(sc, 'rejected')" [attr.aria-pressed]="sc.decision === 'rejected'">✕ Rechazar</button>
                <button type="button" class="btn" (click)="editing.set(sc.id)">✎ Editar</button>
                <button type="button" class="link-del" (click)="confirmDelete.set(sc.id)">Eliminar</button>
              }
            </footer>
          }
        </article>
      } @empty {
        <p class="empty">No hay escenarios. Agrega un caso para continuar.</p>
      }
    </div>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; }
    .muted { color: #64748b; font-size: .85rem; }
    .btn { border: 1px solid #cbd5e1; background: #fff; color: #0f172a; border-radius: 8px; padding: 6px 12px; min-height: 34px; font: inherit; font-size: .85rem; font-weight: 600; cursor: pointer; }
    .btn:hover { background: #f1f5f9; }
    .btn:focus-visible, .link-del:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    .btn-ok.on { background: #16a34a; border-color: #16a34a; color: #fff; }
    .btn-no.on { background: #dc2626; border-color: #dc2626; color: #fff; }
    .btn-solid { background: #2563eb; border-color: #2563eb; color: #fff; }
    .btn-danger { background: #dc2626; border-color: #dc2626; color: #fff; }
    .link-del { all: unset; cursor: pointer; margin-left: auto; font-size: .82rem; color: #b91c1c; text-decoration: underline; }
    .cards { display: grid; gap: 12px; }
    .card { border: 1px solid #e2e8f0; border-left: 4px solid #cbd5e1; border-radius: 10px; background: #fff; padding: 12px 14px; display: grid; gap: 10px; }
    .card.is-approved { border-left-color: #16a34a; }
    .card.is-rejected { border-left-color: #dc2626; }
    .card.is-rejected .cols, .card.is-rejected .t { opacity: .5; }
    .card.is-editing { background: #f8fafc; }
    .card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .cid { font-weight: 700; color: #334155; }
    .t { margin: 0; font-size: .98rem; flex: 1 1 320px; min-width: 0; }
    .title-edit { flex: 1 1 320px; }
    .crit { display: flex; flex-wrap: wrap; gap: 4px; }
    .tag { font-size: .7rem; font-weight: 600; padding: 1px 7px; border-radius: 6px; background: #eef2ff; color: #3730a3; }
    .tag-warn { background: #fef3c7; color: #92400e; }
    .pill { white-space: nowrap; font-size: .7rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #e2e8f0; color: #475569; }
    .pill-approved { background: #dcfce7; color: #166534; } .pill-rejected { background: #fee2e2; color: #991b1b; }
    .notes { margin: 0; padding: 8px 12px 8px 28px; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; font-size: .82rem; color: #78350f; }
    .cols { display: grid; grid-template-columns: 1fr 1.4fr 1.4fr; gap: 16px; font-size: .86rem; line-height: 1.45; }
    .cols h5 { margin: 0 0 4px; font-size: .7rem; text-transform: uppercase; letter-spacing: .04em; color: #64748b; }
    .cols p { margin: 0; overflow-wrap: anywhere; }
    ol { margin: 0; padding-left: 18px; } li + li { margin-top: 3px; }
    .exp { white-space: pre-line; }
    .card-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; border-top: 1px solid #f1f5f9; padding-top: 10px; }
    .confirm { font-size: .82rem; font-weight: 600; color: #991b1b; }
    textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: .85rem; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 8px; resize: vertical; }
    .empty { text-align: center; color: #64748b; padding: 18px; }
    @media (max-width: 860px) { .cols { grid-template-columns: 1fr; gap: 10px; } }
  `],
})
export class AgentApprovalTableComponent {
  readonly scenarios = input.required<AgentScenario[]>();
  /** Solo lectura (corrida ya aprobada o completada): sin botones de edición. */
  readonly readonly = input(false);
  /** Observaciones del juez; las que nombran "escenario N" se muestran dentro de ese caso. */
  readonly notes = input<readonly string[]>([]);
  /** Se emite con la lista nueva al agregar o eliminar. */
  readonly scenariosChange = output<AgentScenario[]>();
  /** Se emite tras cualquier cambio in situ (decisión, edición). */
  readonly changed = output<void>();

  private readonly host = inject(ElementRef<HTMLElement>);
  readonly editing = signal<string | null>(null);
  readonly confirmDelete = signal<string | null>(null);

  label(sc: AgentScenario): string {
    return sc.decision === 'approved' || (this.readonly() && sc.decision === 'pending') ? 'Aprobado' : sc.decision === 'rejected' ? 'Rechazado' : 'Pendiente';
  }

  pillOf(sc: AgentScenario): string {
    return sc.decision === 'pending' && this.readonly() ? 'approved' : sc.decision;
  }

  notesFor(n: number): string[] {
    return this.notes().filter((note) => scenarioNumbersIn(note).includes(n));
  }

  stepsText(sc: AgentScenario): string {
    return sc.steps.map((s) => s.accion).join('\n');
  }

  setSteps(sc: AgentScenario, text: string): void {
    sc.steps = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((accion, i) => ({ numero_paso: i + 1, accion }));
    this.changed.emit();
  }

  decide(sc: AgentScenario, decision: AgentScenario['decision']): void {
    sc.decision = sc.decision === decision ? 'pending' : decision;
    this.changed.emit();
  }

  approveAll(): void {
    this.scenarios().forEach((s) => { if (s.decision === 'pending') s.decision = 'approved'; });
    this.changed.emit();
  }

  rejectAll(): void {
    this.scenarios().forEach((s) => { if (s.decision === 'pending') s.decision = 'rejected'; });
    this.changed.emit();
  }

  add(): void {
    const sc: AgentScenario = {
      id: `esc-${Date.now().toString(36)}`,
      title: 'Nuevo escenario',
      preconditions: '',
      steps: [{ numero_paso: 1, accion: 'Nuevo paso' }],
      expectedResults: '',
      coveredCriteria: [],
      decision: 'approved',
    };
    this.scenariosChange.emit([...this.scenarios(), sc]);
    this.editing.set(sc.id);
    setTimeout(() => this.host.nativeElement.querySelector(`#scn-${sc.id}`)?.scrollIntoView({ block: 'nearest' }), 50);
  }

  remove(sc: AgentScenario): void {
    this.confirmDelete.set(null);
    if (this.editing() === sc.id) this.editing.set(null);
    this.scenariosChange.emit(this.scenarios().filter((s) => s.id !== sc.id));
  }
}

/** Números de escenario que menciona una observación ("Escenario 6", "escenarios 2, 3, 4 y 7", "(escenario 1)"). */
export function scenarioNumbersIn(note: string): number[] {
  const out: number[] = [];
  for (const m of note.matchAll(/escenarios?\s+((?:\d+\s*(?:,|y|e)?\s*)+)/gi)) {
    for (const d of m[1].match(/\d+/g) ?? []) out.push(Number(d));
  }
  return [...new Set(out)];
}
