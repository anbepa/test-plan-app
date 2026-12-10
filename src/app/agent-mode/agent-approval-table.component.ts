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
      <div class="bar-left">
        <button type="button" class="btn" (click)="approveAll()">Aprobar pendientes</button>
        <button type="button" class="btn" (click)="rejectAll()">Rechazar pendientes</button>
      </div>
      <button type="button" class="btn btn-add" (click)="add()">+ Agregar caso</button>
    </div>
    }

    <div class="scroll" role="region" aria-label="Escenarios a aprobar" tabindex="0">
      <table>
        <thead>
          <tr>
            <th class="c-id">ID Caso</th><th class="c-title">Escenario de Prueba</th><th class="c-pre">Precondiciones</th>
            <th class="c-steps">Paso a Paso</th><th class="c-exp">Resultado Esperado</th><th class="c-act">Acciones</th>
          </tr>
        </thead>
        <tbody>
          @for (sc of scenarios(); track sc.id; let i = $index) {
            <tr [attr.id]="'scn-' + sc.id" [class.is-rejected]="sc.decision === 'rejected'" [class.is-approved]="sc.decision === 'approved'" [class.is-editing]="editing() === sc.id">
              <td class="c-id" data-label="ID Caso">
                <span class="cid">CP{{ i + 1 }}</span>
                <span [class]="'pill pill-' + sc.decision">{{ label(sc) }}</span>
              </td>
              @if (editing() === sc.id && !readonly()) {
                <td data-label="Escenario"><textarea rows="3" [(ngModel)]="sc.title" aria-label="Título del escenario" (ngModelChange)="changed.emit()"></textarea></td>
                <td data-label="Precondiciones"><textarea rows="3" [(ngModel)]="sc.preconditions" aria-label="Precondiciones" (ngModelChange)="changed.emit()"></textarea></td>
                <td data-label="Paso a paso"><textarea rows="6" [ngModel]="stepsText(sc)" (ngModelChange)="setSteps(sc, $event)" aria-label="Pasos, uno por línea" placeholder="Un paso por línea"></textarea></td>
                <td data-label="Resultado esperado"><textarea rows="6" [(ngModel)]="sc.expectedResults" aria-label="Resultado esperado" (ngModelChange)="changed.emit()"></textarea></td>
                <td class="c-act" data-label="Acciones">
                  <button type="button" class="ic ic-ok" (click)="editing.set(null)" title="Listo" aria-label="Terminar edición">✓</button>
                </td>
              } @else {
                <td data-label="Escenario"><strong class="t">{{ sc.title || 'Sin título' }}</strong>
                  @if (!sc.coveredCriteria.length) { <span class="tag-warn" title="No declara qué criterio cubre">Sin criterio</span> }
                </td>
                <td data-label="Precondiciones">{{ sc.preconditions }}</td>
                <td data-label="Paso a paso"><ol>@for (st of sc.steps; track $index) { <li>{{ st.accion }}</li> }</ol></td>
                <td data-label="Resultado esperado" class="exp">{{ sc.expectedResults }}</td>
                <td class="c-act" data-label="Acciones">
                  @if (readonly()) {
                    <span class="ro">—</span>
                  } @else if (confirmDelete() === sc.id) {
                    <span class="confirm">¿Eliminar?</span>
                    <button type="button" class="ic ic-no" (click)="remove(sc)" title="Sí, eliminar" aria-label="Confirmar eliminación">✓</button>
                    <button type="button" class="ic" (click)="confirmDelete.set(null)" title="Cancelar" aria-label="Cancelar eliminación">✕</button>
                  } @else {
                    <button type="button" class="ic ic-ok" [class.on]="sc.decision === 'approved'" (click)="decide(sc, 'approved')" [attr.aria-pressed]="sc.decision === 'approved'" title="Aprobar" aria-label="Aprobar escenario">✓</button>
                    <button type="button" class="ic ic-no" [class.on]="sc.decision === 'rejected'" (click)="decide(sc, 'rejected')" [attr.aria-pressed]="sc.decision === 'rejected'" title="Rechazar" aria-label="Rechazar escenario">✕</button>
                    <button type="button" class="ic" (click)="editing.set(sc.id)" title="Editar" aria-label="Editar escenario">✎</button>
                    <button type="button" class="ic" (click)="confirmDelete.set(sc.id)" title="Eliminar" aria-label="Eliminar escenario">🗑</button>
                  }
                </td>
              }
            </tr>
          } @empty {
            <tr class="empty"><td colspan="6">No hay escenarios. Agrega un caso para continuar.</td></tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
    .bar-left { display: flex; flex-wrap: wrap; gap: 8px; }
    .btn { border: 1px solid #cbd5e1; background: #fff; color: #1d4ed8; border-radius: 8px; padding: 6px 12px; font: inherit; font-size: .85rem; font-weight: 600; cursor: pointer; }
    .btn:hover { background: #eff6ff; }
    .scroll { max-height: 52vh; overflow: auto; border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; }
    .scroll:focus-visible, .btn:focus-visible, .ic:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: .82rem; line-height: 1.4; }
    th { overflow-wrap: normal; position: sticky; top: 0; z-index: 1; background: #f1f5f9; text-align: left; padding: 8px 8px; font-weight: 700; color: #334155; border-bottom: 1px solid #e2e8f0; white-space: normal; }
    td { padding: 8px 8px; vertical-align: top; border-bottom: 1px solid #e2e8f0; overflow-wrap: break-word; }
    tr:last-child td { border-bottom: 0; }
    .c-id { width: 88px; } .c-act { width: 88px; text-align: right; }
    .c-title { width: 17%; } .c-pre { width: 17%; } .c-steps { width: 26%; } .c-exp { width: 23%; }
    .c-act .ic { margin: 0 0 4px 4px; width: 32px; height: 32px; }
    ol { margin: 0; padding-left: 18px; } .exp { white-space: pre-line; }
    .cid { display: block; font-weight: 700; margin-bottom: 4px; }
    .pill { display: inline-block; white-space: nowrap; font-size: .68rem; font-weight: 700; padding: 1px 7px; border-radius: 999px; background: #e2e8f0; color: #475569; }
    .pill-approved { background: #dcfce7; color: #166534; } .pill-rejected { background: #fee2e2; color: #991b1b; }
    tr.is-rejected td:not(.c-act):not(.c-id) { opacity: .5; }
    tr.is-editing { background: #f8fafc; }
    .tag-warn { display: inline-block; margin-left: 6px; font-size: .68rem; padding: 1px 6px; border-radius: 6px; background: #fef3c7; color: #92400e; }
    textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: .82rem; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 8px; resize: vertical; min-height: 60px; }
    .ic { width: 30px; height: 30px; border-radius: 50%; border: 1px solid #cbd5e1; background: #fff; color: #475569; cursor: pointer; font-size: .9rem; line-height: 1; margin-left: 3px; }
    .ic:hover { background: #f1f5f9; }
    .ic-ok.on { background: #16a34a; border-color: #16a34a; color: #fff; } .ic-no.on { background: #dc2626; border-color: #dc2626; color: #fff; }
    .confirm { font-size: .75rem; font-weight: 600; color: #991b1b; margin-right: 4px; }
    .ro { font-size: .75rem; color: #64748b; }
    .empty td { text-align: center; color: #64748b; padding: 18px; }
    @media (max-width: 720px) {
      .scroll { max-height: 58vh; border: 0; background: transparent; }
      table, tbody, tr, td { display: block; width: auto; }
      thead { position: absolute; left: -9999px; }
      tr { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; margin-bottom: 8px; padding: 4px 0; }
      td { border: 0; padding: 5px 12px; }
      td[data-label]::before { content: attr(data-label); display: block; font-size: .68rem; text-transform: uppercase; letter-spacing: .03em; font-weight: 700; color: #64748b; }
      .c-id { display: flex; align-items: center; gap: 8px; width: auto; } .c-id::before { display: none !important; } .cid { margin: 0; }
      .c-act { text-align: left; width: auto; padding-bottom: 8px; } .c-act::before { display: none !important; }
      .ic { width: 38px; height: 38px; margin: 0 6px 0 0; }
    }
  `],
})
export class AgentApprovalTableComponent {
  readonly scenarios = input.required<AgentScenario[]>();
  /** Solo lectura (corrida ya aprobada o completada): sin botones de edición. */
  readonly readonly = input(false);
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
