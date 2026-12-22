import { DOCUMENT } from '@angular/common';
import { AfterViewInit, Directive, ElementRef, OnDestroy, inject, input, output } from '@angular/core';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Fondo de un modal o menú. Pide cerrar con un clic fuera del contenido o con Escape.
 * Si contiene un `role="dialog"`, lleva el foco adentro, lo mantiene ahí con Tab y al cerrar
 * lo devuelve al control que lo abrió.
 *
 *   <div class="modal-backdrop" appBackdrop (dismiss)="cerrar()">
 *     <div role="dialog" aria-modal="true" aria-label="…">…</div>
 *   </div>
 */
@Directive({
  selector: '[appBackdrop]',
  host: {
    '(click)': 'onClick($event)',
    '(keydown.tab)': 'keepFocus($event)',
    '(keydown.shift.tab)': 'keepFocus($event)',
    '(document:keydown.escape)': 'onEscape()',
  },
})
export class BackdropDirective implements AfterViewInit, OnDestroy {
  /** Fondos abiertos, del más antiguo al más reciente: Escape solo cierra el último. */
  private static readonly open: BackdropDirective[] = [];

  /** `false` si Escape no debe cerrar (editores con cambios sin guardar, o si el componente ya lo maneja). */
  readonly closeOnEscape = input(true);
  readonly dismiss = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly document = inject(DOCUMENT);
  private readonly opener = this.document.activeElement as HTMLElement | null;

  constructor() {
    BackdropDirective.open.push(this);
  }

  ngAfterViewInit(): void {
    const dialog = this.dialog;
    if (!dialog || dialog.contains(this.document.activeElement)) return;
    if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;
    dialog.style.outline = 'none';
    dialog.focus({ preventScroll: true });
  }

  ngOnDestroy(): void {
    const stack = BackdropDirective.open;
    stack.splice(stack.indexOf(this), 1);
    const active = this.document.activeElement;
    const focusLost = !active || active === this.document.body || this.host.contains(active);
    if (this.dialog && focusLost && this.opener?.isConnected) this.opener.focus({ preventScroll: true });
  }

  protected onClick(event: Event): void {
    if (event.target === this.host) this.dismiss.emit();
  }

  protected onEscape(): void {
    if (this.closeOnEscape() && BackdropDirective.open.at(-1) === this) this.dismiss.emit();
  }

  protected keepFocus(event: Event): void {
    const dialog = this.dialog;
    if (!dialog) return;
    const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
    const active = this.document.activeElement;
    const back = (event as KeyboardEvent).shiftKey;
    const atEdge = back ? active === items[0] || active === dialog : active === items.at(-1);
    if (items.length && !atEdge) return;
    event.preventDefault();
    (back ? items.at(-1) : items[0])?.focus();
  }

  private get dialog(): HTMLElement | null {
    return this.host.querySelector<HTMLElement>('[role="dialog"]');
  }
}
