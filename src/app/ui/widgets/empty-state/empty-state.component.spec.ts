import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EmptyStateComponent } from './empty-state.component';

@Component({
  imports: [EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-empty-state heading="Sin datos" text="Crea el primero."><button>Crear</button></app-empty-state>`,
})
class HostComponent {}

describe('EmptyStateComponent', () => {
  it('muestra título, texto y la acción proyectada', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('h3')?.textContent).toBe('Sin datos');
    expect(root.querySelector('p')?.textContent).toBe('Crea el primero.');
    expect(root.querySelector('.empty-state button')?.textContent).toBe('Crear');
    expect(root.querySelector('app-empty-state')?.hasAttribute('title')).toBeFalse();
  });
});
