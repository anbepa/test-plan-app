import { TestBed } from '@angular/core/testing';
import { LoaderComponent } from './loader.component';

describe('LoaderComponent', () => {
  it('muestra el tamaño mediano por defecto y el pequeño cuando se pide', () => {
    const fixture = TestBed.createComponent(LoaderComponent);
    fixture.detectChanges();
    const loader = fixture.nativeElement.querySelector('.loader') as HTMLElement;
    expect(loader.classList.contains('loader--sm')).toBeFalse();
    expect(loader.getAttribute('aria-hidden')).toBe('true');

    fixture.componentRef.setInput('size', 'sm');
    fixture.detectChanges();
    expect(loader.classList.contains('loader--sm')).toBeTrue();
  });
});
