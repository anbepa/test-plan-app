import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { StatusTagComponent } from './status-tag.component';

@Component({
  imports: [StatusTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-status-tag tone="success">Conectado</app-status-tag>`,
})
class HostComponent {}

describe('StatusTagComponent', () => {
  it('muestra el texto con su tono', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const tag = (fixture.nativeElement as HTMLElement).querySelector('.status-tag') as HTMLElement;
    expect(tag.textContent).toBe('Conectado');
    expect(tag.getAttribute('data-tone')).toBe('success');
  });
});
