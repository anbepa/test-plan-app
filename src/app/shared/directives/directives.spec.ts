import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BackdropDirective } from './backdrop.directive';
import { ClickBoundaryDirective } from './click-boundary.directive';
import { FocusOnOpenDirective } from './focus-on-open.directive';

@Component({
  imports: [BackdropDirective, ClickBoundaryDirective, FocusOnOpenDirective],
  template: `
    <button id="opener">Abrir</button>
    @if (outer) {
      <div id="outer" appBackdrop [closeOnEscape]="escape" (dismiss)="closed.push('outer')">
        <div role="dialog" aria-label="Exterior">
          <button id="first">Uno</button>
          <button id="last">Dos</button>
        </div>
      </div>
    }
    @if (inner) {
      <div id="inner" appBackdrop (dismiss)="closed.push('inner')"></div>
    }
    <div id="row" tabindex="0" role="button" (click)="row = row + 1" (keydown.enter)="row = row + 1">
      <div appClickBoundary><button id="action">Acción</button></div>
    </div>
    @if (editing) {
      <input id="field" appFocusOnOpen />
    }
  `,
})
class HostComponent {
  outer = false;
  inner = false;
  escape = true;
  editing = false;
  row = 0;
  closed: string[] = [];
}

describe('directivas de teclado y foco', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  const el = (id: string) => document.getElementById(id)!;
  const press = (target: EventTarget, key: string, shiftKey = false) => {
    const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  const show = (changes: Partial<HostComponent>) => {
    Object.assign(host, changes);
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
    el('opener').focus();
  });

  it('cierra con clic en el fondo o Escape, no con clic en el contenido', () => {
    show({ outer: true });
    el('first').click();
    expect(host.closed).toEqual([]);
    el('outer').click();
    press(document, 'Escape');
    expect(host.closed).toEqual(['outer', 'outer']);
  });

  it('Escape cierra solo el último abierto y respeta closeOnEscape', () => {
    show({ outer: true, inner: true });
    press(document, 'Escape');
    expect(host.closed).toEqual(['inner']);
    show({ inner: false, escape: false });
    press(document, 'Escape');
    expect(host.closed).toEqual(['inner']);
  });

  it('lleva el foco al diálogo, lo mantiene con Tab y lo devuelve al cerrar', () => {
    show({ outer: true });
    expect(document.activeElement?.getAttribute('role')).toBe('dialog');
    el('last').focus();
    expect(press(el('last'), 'Tab').defaultPrevented).toBeTrue();
    expect(document.activeElement).toBe(el('first'));
    press(el('first'), 'Tab', true);
    expect(document.activeElement).toBe(el('last'));
    show({ outer: false });
    expect(document.activeElement).toBe(el('opener'));
  });

  it('los controles de una fila no activan la fila, ni con clic ni con teclado', () => {
    el('action').click();
    press(el('action'), 'Enter');
    expect(host.row).toBe(0);
    press(el('row'), 'Enter');
    expect(host.row).toBe(1);
  });

  it('enfoca el campo que se abre para editar', () => {
    show({ editing: true });
    expect(document.activeElement).toBe(el('field'));
  });
});
