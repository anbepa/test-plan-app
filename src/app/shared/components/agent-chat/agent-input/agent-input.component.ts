import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

/** Caja de texto del chat: Enter envía, Shift+Enter hace salto de línea y Esc detiene. */
@Component({
  selector: 'app-agent-input',
  standalone: true,
  imports: [FormsModule],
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
  readonly submitted = output<void>();
  readonly stopped = output<void>();

  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');
  protected readonly canSend = computed(() => !!this.value().trim() && !this.disabled());

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.running()) {
      event.preventDefault();
      this.stopped.emit();
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!this.running()) this.submitted.emit();
    }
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
