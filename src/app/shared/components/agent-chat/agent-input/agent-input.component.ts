import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { type AgentPrompt, pendingBlank } from '@domain/models/agent-prompts/agent-prompt.model';
import { AgentPromptBarComponent } from '../agent-prompt-bar/agent-prompt-bar.component';

/** Pantalla táctil sin teclado físico: ahí Enter es salto de línea, porque no hay Shift+Enter. */
export const isTouchDevice = (): boolean => matchMedia('(hover: none) and (pointer: coarse)').matches;

/**
 * Caja de texto del chat, con sus prompts frecuentes. Con teclado, Enter envía, Shift+Enter hace salto de
 * línea y Esc detiene; en el celular Enter hace salto de línea y se envía con el botón.
 */
@Component({
  selector: 'app-agent-input',
  imports: [FormsModule, AgentPromptBarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './agent-input.component.html',
  styleUrls: ['./agent-input.component.scss'],
})
export class AgentInputComponent {
  readonly value = model('');
  readonly running = input(false);
  readonly disabled = input(false);
  readonly placeholder = input('Escribe tu pregunta…');
  readonly label = input('Pregunta para el agente');
  readonly prompts = input<readonly AgentPrompt[]>([]);
  /** Sección de Configuración donde se editan los prompts; sin ella, no se muestran. */
  readonly promptsSection = input('');
  readonly submitted = output<void>();
  readonly stopped = output<void>();

  private readonly touch = isTouchDevice();
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');
  /** Espacio de un prompt que faltó llenar al intentar enviar. */
  private readonly missing = signal('');
  protected readonly missingBlank = computed(() => (this.value().includes(this.missing()) ? this.missing() : ''));
  protected readonly canSend = computed(() => !!this.value().trim() && !this.disabled());

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.running()) {
      event.preventDefault();
      this.stopped.emit();
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !this.touch) {
      event.preventDefault();
      if (!this.running()) this.submit();
    }
  }

  /** Envía, salvo que quede un espacio del prompt sin llenar: lo selecciona para escribir encima. */
  protected submit(): void {
    const blank = pendingBlank(this.value(), this.prompts());
    this.missing.set(blank);
    if (blank) this.select(blank);
    else this.submitted.emit();
  }

  /** Llena la pregunta con un prompt, sin enviarla, y deja seleccionado lo primero que hay que completar. */
  protected usePrompt(prompt: AgentPrompt): void {
    this.missing.set('');
    this.value.set(prompt.text);
    setTimeout(() => this.select(pendingBlank(prompt.text, [prompt])));
  }

  private select(blank: string): void {
    const box = this.box()?.nativeElement;
    if (!box || !blank) return this.focus(true);
    const start = box.value.indexOf(blank);
    box.focus();
    box.setSelectionRange(start, start + blank.length);
  }

  /** Lleva el foco a la caja; con `atEnd`, el cursor queda al final del texto. */
  focus(atEnd = false): void {
    const box = this.box()?.nativeElement;
    if (!box) return;
    box.focus();
    if (atEnd) {
      box.setSelectionRange(box.value.length, box.value.length);
      box.scrollTop = box.scrollHeight;
    }
  }
}
