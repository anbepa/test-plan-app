import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormControl, FormRecord, ReactiveFormsModule } from '@angular/forms';
import type { QaPendingAction } from '@core/ai/qa-agent/qa-agent.models';
import { QA_AGENT_TEXTS } from '../qa-agent.texts';

/** Lo que decidió el usuario sobre una acción (la página lo convierte en una decisión con hash). */
export interface ApprovalChoice {
  id: string;
  approved: boolean;
  /** Solo los campos de texto que el usuario cambió. */
  edited?: Record<string, string>;
  /** Segunda confirmación de una acción peligrosa. */
  confirmed?: boolean;
}

interface ActionState {
  approved: boolean;
  editing: boolean;
  confirmed: boolean;
}

/**
 * Tarjeta de aprobación de acciones de escritura (presentacional): muestra qué se va a hacer y con
 * qué datos; permite aprobar, rechazar o editar cada acción, y pide una segunda confirmación a las
 * peligrosas. No ejecuta nada: emite las decisiones.
 */
@Component({
  selector: 'app-action-approval-card',
  standalone: true,
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './action-approval-card.component.html',
  styleUrls: ['./action-approval-card.component.scss'],
})
export class ActionApprovalCardComponent {
  readonly actions = input.required<readonly QaPendingAction[]>();
  readonly busy = input(false);
  readonly decided = output<ApprovalChoice[]>();

  protected readonly texts = QA_AGENT_TEXTS.approval;
  protected readonly state = signal<Record<string, ActionState>>({});
  protected readonly forms = signal<Record<string, FormRecord<FormControl<string>>>>({});

  /** Una acción peligrosa aprobada sin segunda confirmación bloquea el envío. */
  protected readonly missingConfirmation = computed(() =>
    this.actions().some((a) => a.kind === 'danger' && this.state()[a.id]?.approved && !this.state()[a.id]?.confirmed),
  );
  protected readonly approvedCount = computed(() => this.actions().filter((a) => this.state()[a.id]?.approved).length);

  private readonly primary = viewChild<ElementRef<HTMLButtonElement>>('primary');

  constructor() {
    effect(() => {
      const actions = this.actions();
      const state: Record<string, ActionState> = {};
      const forms: Record<string, FormRecord<FormControl<string>>> = {};
      for (const action of actions) {
        state[action.id] = { approved: true, editing: false, confirmed: false };
        const form = new FormRecord<FormControl<string>>({});
        for (const d of action.details.filter((x) => x.editable)) {
          form.addControl(d.key, new FormControl(d.value, { nonNullable: true }));
        }
        forms[action.id] = form;
      }
      this.state.set(state);
      this.forms.set(forms);
    });
    afterNextRender(() => this.primary()?.nativeElement.focus({ preventScroll: true }));
  }

  protected setApproved(id: string, approved: boolean): void {
    this.patch(id, { approved, ...(approved ? {} : { confirmed: false, editing: false }) });
  }

  protected toggleEdit(id: string): void {
    this.patch(id, { editing: !this.state()[id]?.editing });
  }

  protected setConfirmed(id: string, confirmed: boolean): void {
    this.patch(id, { confirmed });
  }

  protected setAll(approved: boolean): void {
    for (const action of this.actions()) this.setApproved(action.id, approved);
  }

  protected rejectAll(): void {
    this.setAll(false);
    this.submit();
  }

  protected submit(): void {
    if (this.busy() || this.missingConfirmation()) return;
    const choices = this.actions().map((action) => {
      const s = this.state()[action.id];
      const edited = s?.approved ? this.editedValues(action) : undefined;
      return {
        id: action.id,
        approved: !!s?.approved,
        ...(edited ? { edited } : {}),
        ...(action.kind === 'danger' && s?.confirmed ? { confirmed: true } : {}),
      };
    });
    this.decided.emit(choices);
  }

  /** Valor a mostrar: el editado por el usuario o el que propuso el agente. */
  protected shownValue(id: string, key: string, proposed: string): string {
    return this.forms()[id]?.get(key)?.value ?? proposed;
  }

  protected hasEditable(action: QaPendingAction): boolean {
    return action.details.some((d) => d.editable);
  }

  protected kindLabel(action: QaPendingAction): string {
    return action.kind === 'danger' ? this.texts.danger : this.texts.write;
  }

  /** Campos cambiados respecto de lo que propuso el agente (sin cambios = undefined). */
  private editedValues(action: QaPendingAction): Record<string, string> | undefined {
    const form = this.forms()[action.id];
    if (!form) return undefined;
    const changed: Record<string, string> = {};
    for (const d of action.details.filter((x) => x.editable)) {
      const value = (form.controls[d.key]?.value ?? d.value).trim();
      if (value !== d.value) changed[d.key] = value;
    }
    return Object.keys(changed).length ? changed : undefined;
  }

  private patch(id: string, changes: Partial<ActionState>): void {
    this.state.update((all) => ({ ...all, [id]: { ...all[id], ...changes } }));
  }
}
