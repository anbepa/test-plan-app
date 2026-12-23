import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalComponent } from './modal.component';

@Component({
  imports: [ModalComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-modal heading="Nueva Ejecución" headingId="titulo-prueba" (closed)="closes = closes + 1">
      <div class="modal-body">Contenido</div>
    </app-modal>
  `,
})
class HostComponent {
  closes = 0;
}

describe('ModalComponent', () => {
  it('muestra un diálogo con su título y contenido, y avisa al cerrar', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const dialog = root.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.getAttribute('aria-labelledby')).toBe('titulo-prueba');
    expect(root.querySelector('#titulo-prueba')?.textContent).toBe('Nueva Ejecución');
    expect(dialog.querySelector('.modal-body')?.textContent).toBe('Contenido');

    root.querySelector<HTMLButtonElement>('.modal-close-btn')!.click();
    (root.querySelector('.modal-overlay') as HTMLElement).click();
    expect(fixture.componentInstance.closes).toBe(2);
  });
});
