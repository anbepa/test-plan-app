import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  TemplateRef,
  contentChild,
  input,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { renderMermaidDiagrams } from '@shared/utils/mermaid-diagrams';
import { AgentMessageComponent } from './agent-message/agent-message.component';
import { AgentChatRun, AgentChatTurn } from './agent-chat.models';

/** Contexto de la plantilla `#turnExtra`: lo que cada agente agrega bajo una respuesta. */
export interface AgentTurnContext<T extends AgentChatTurn = AgentChatTurn> {
  $implicit: T;
  index: number;
}

/**
 * Lista de mensajes del chat de un agente (presentacional): historial, respuesta en curso,
 * errores y diagramas Mermaid. Cada agente agrega lo suyo con una plantilla `#turnExtra`
 * (por ejemplo, las propuestas) y el estado vacío con `[agentChatEmpty]`.
 */
@Component({
  selector: 'app-agent-chat',
  standalone: true,
  imports: [AgentMessageComponent, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './agent-chat.component.html',
  styleUrls: ['./agent-chat.component.scss'],
})
export class AgentChatComponent implements AfterViewChecked {
  readonly turns = input<readonly AgentChatTurn[]>([]);
  readonly run = input<AgentChatRun | null>(null);
  readonly loadingText = input<string | null>(null);
  /** Error de carga (arriba de la conversación). */
  readonly topError = input<string | null>(null);
  /** Errores de la última respuesta (debajo de la conversación). */
  readonly errors = input<readonly (string | null | undefined)[]>([]);
  /** Prefijo de los ids de los diagramas (únicos por pantalla). */
  readonly diagramPrefix = input('diagrama-agente');

  protected readonly turnExtra = contentChild<TemplateRef<AgentTurnContext>>('turnExtra');
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');

  /** Los bloques ```mermaid de las respuestas se dibujan cuando ya están en pantalla. */
  ngAfterViewChecked(): void {
    const root = this.scroller()?.nativeElement;
    if (root?.querySelector('.md-diagram:not([data-state])')) void renderMermaidDiagrams(root, this.diagramPrefix());
  }

  scrollToEnd(): void {
    setTimeout(() => {
      const el = this.scroller()?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    }, 0);
  }
}
