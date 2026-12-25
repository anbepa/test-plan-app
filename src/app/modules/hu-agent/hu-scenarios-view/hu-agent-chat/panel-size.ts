import { signal } from '@angular/core';

const STORAGE_KEY = 'hu-agent-panel';
const MIN_WIDTH = 380;
const DEFAULT_WIDTH = 640;
const KEY_STEP = 40;

/** Ancho del panel del chat: "Ampliar", arrastrar el borde o las flechas. Se recuerda en este navegador. */
export class PanelSize {
  readonly wide = signal(false);
  readonly width = signal<number | null>(null);
  readonly resizing = signal(false);

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      this.wide.set(!!saved.wide);
      this.width.set(typeof saved.width === 'number' && saved.width >= MIN_WIDTH ? saved.width : null);
    } catch {
      // Sin preferencia guardada: ancho normal.
    }
  }

  toggleWide(): void {
    this.set(!this.wide(), null);
    this.save();
  }

  /** Doble clic en el borde: vuelve al ancho normal. */
  reset(): void {
    this.set(false, null);
    this.save();
  }

  /** Arrastrar el borde izquierdo cambia el ancho (en el celular el panel ocupa toda la pantalla). */
  startResize(event: PointerEvent): void {
    if (window.innerWidth <= 640) return;
    event.preventDefault();
    this.resizing.set(true);
    const move = (e: PointerEvent) => this.set(false, window.innerWidth - e.clientX);
    const up = () => {
      this.resizing.set(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      this.save();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  resizeWithKeys(event: KeyboardEvent, panel: HTMLElement): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const current = this.width() || panel.offsetWidth || DEFAULT_WIDTH;
    this.set(false, current + (event.key === 'ArrowLeft' ? KEY_STEP : -KEY_STEP));
    this.save();
  }

  private set(wide: boolean, width: number | null): void {
    this.wide.set(wide);
    this.width.set(width && Math.round(Math.max(MIN_WIDTH, Math.min(width, window.innerWidth))));
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ wide: this.wide(), width: this.width() }));
    } catch {
      // Sin almacenamiento: solo vale para esta sesión.
    }
  }
}
