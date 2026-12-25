import { DestroyRef, Injectable, NgZone, inject, signal } from '@angular/core';
import { FlowStepId } from './generator.types';
import { GeneratorDom } from './generator-dom';

/** Margen para que el clic o el toque que quitó el foco llegue a su botón antes de mover la página. */
const FOLD_DELAY_MS = 300;

/** Qué pasos quedan abiertos (por el usuario o por el foco) y los avisos de cada uno. */
@Injectable()
export class StepPanelsStore {
  private readonly dom = inject(GeneratorDom);

  /** Por qué un paso se limpió o se rehízo solo (p. ej. al importar otra HU). */
  readonly notices = signal<Partial<Record<FlowStepId, string>>>({});
  /** Pasos completados que el usuario abrió a mano: no se vuelven a resumir solos. */
  readonly opened = signal<FlowStepId[]>([]);
  /** Paso donde está el foco: no se resume mientras se escribe en él. */
  readonly focused = signal<FlowStepId | null>(null);

  private isPointerDown = false;
  /** Paso que perdió el foco con el puntero aún presionado. */
  private leaving: FlowStepId | null = null;
  private foldTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const stopTracking = inject(NgZone).runOutsideAngular(() => this.trackPointer());
    inject(DestroyRef).onDestroy(() => {
      stopTracking();
      clearTimeout(this.foldTimer);
    });
  }

  notify(id: FlowStepId, message: string): void {
    this.notices.update((notices) => ({ ...notices, [id]: message }));
  }

  dismissNotice(id: FlowStepId): void {
    this.notices.update((notices) => ({ ...notices, [id]: undefined }));
  }

  /**
   * Mientras el usuario elige organización, repositorio y rama, el paso no debe cerrarse solo: al elegir
   * el repositorio se selecciona su rama principal y el paso queda "completo". En móvil los selectores
   * nativos no retienen el foco y se contraía sin dejar elegir la rama de la HU.
   */
  keepOpen(id: FlowStepId): void {
    this.opened.update((opened) => [...opened.filter((other) => other !== id), id]);
  }

  /** Editar / Contraer: depende solo de si el usuario abrió el paso, no del foco. */
  toggle(id: FlowStepId): void {
    if (this.opened().includes(id)) {
      this.fold(id);
    } else {
      this.keepOpen(id);
      this.dom.growFields();
    }
  }

  fold(id: FlowStepId): void {
    this.opened.update((opened) => opened.filter((other) => other !== id));
    if (this.focused() === id) this.focused.set(null);
  }

  reset(): void {
    this.notices.set({});
    this.opened.set([]);
    this.focused.set(null);
  }

  // ── Foco ──

  onFocusIn(id: FlowStepId, event: FocusEvent): void {
    // El foco que toma el propio botón Editar/Contraer no abre el paso: lo decide el clic.
    if ((event.target as HTMLElement).closest('.flow-step-toggle')) return;
    this.focused.set(id);
  }

  onFocusOut(id: FlowStepId, event: FocusEvent): void {
    if ((event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) return;
    // Si el foco sale por un clic (p. ej. en "Generar"), contraer el paso ahora movería la página antes de
    // soltar el botón y el clic se perdería: se contrae después de soltar.
    if (this.isPointerDown) this.leaving = id;
    else this.foldSoon(id);
  }

  private foldSoon(id: FlowStepId): void {
    clearTimeout(this.foldTimer);
    this.foldTimer = setTimeout(() => {
      if (this.focused() === id && !this.dom.hasFocus(id)) this.focused.set(null);
    }, FOLD_DELAY_MS);
  }

  /**
   * Escuchas del puntero FUERA de la detección de cambios: si cada toque la dispara, se reconstruye parte
   * de la página y Safari en iOS descarta el toque (los radios y botones "no hacían nada").
   */
  private trackPointer(): () => void {
    const onDown = () => (this.isPointerDown = true);
    const onUp = () => {
      this.isPointerDown = false;
      if (this.leaving) this.foldSoon(this.leaving);
      this.leaving = null;
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
    };
  }
}
