import { ElementRef, Injectable, Injector, afterNextRender, inject } from '@angular/core';
import { focusAfterRender } from '@shared/utils/focus-after-render';
import { FlowStepId } from './generator.types';

/** Debe coincidir con el `max-height` de `.auto-grow` en el CSS. */
const MAX_FIELD_HEIGHT = 480;

/** Lo que el flujo hace directamente sobre la pantalla: alto de los campos, foco y desplazamiento. */
@Injectable()
export class GeneratorDom {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  /** Alto igual al contenido; pasado el máximo, el campo se desplaza por dentro. */
  growField(target: EventTarget | null): void {
    const field = target as HTMLTextAreaElement;
    field.style.height = 'auto';
    const height = field.scrollHeight;
    field.style.height = `${Math.min(height, MAX_FIELD_HEIGHT)}px`;
    field.style.overflowY = height > MAX_FIELD_HEIGHT ? 'auto' : 'hidden';
  }

  /** Ajusta los campos largos del formulario cuando cambian sin que el usuario escriba. */
  growFields(): void {
    // `ngModel` escribe el valor justo después de pintar: se espera un turno más.
    this.afterRender(() =>
      setTimeout(() => this.host.querySelectorAll('textarea.auto-grow').forEach((field) => this.growField(field))),
    );
  }

  editField(id: string): void {
    this.growFields();
    focusAfterRender(this.injector, () => this.host.querySelector<HTMLTextAreaElement>(`#${id}`));
  }

  scrollToStep(id: FlowStepId): void {
    this.afterRender(() => this.step(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  hasFocus(id: FlowStepId): boolean {
    return !!this.step(id)?.contains(document.activeElement);
  }

  private step(id: FlowStepId): Element | null {
    return this.host.querySelector(`#flow-step-${id}`);
  }

  private afterRender(callback: () => void): void {
    afterNextRender(callback, { injector: this.injector });
  }
}
