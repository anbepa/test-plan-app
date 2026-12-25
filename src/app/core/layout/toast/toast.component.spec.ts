import { TestBed } from '@angular/core/testing';
import { ToastService } from '@core/services/toast.service';
import { ToastComponent } from './toast.component';

describe('ToastComponent', () => {
  it('cada aviso muestra su icono, y el de carga un indicador sin botón de cerrar', () => {
    const fixture = TestBed.createComponent(ToastComponent);
    const toast = TestBed.inject(ToastService);
    const host = fixture.nativeElement as HTMLElement;
    toast.error('No se pudo guardar');
    fixture.detectChanges();
    expect(host.querySelector('.toast-error .toast-icon path')?.getAttribute('d')).toBeTruthy();
    host.querySelector<HTMLButtonElement>('.toast-close')!.click();
    toast.loading('Guardando…');
    fixture.detectChanges();
    expect(host.querySelector('.toast-error')).toBeNull();
    expect(host.querySelector('.toast-loading .spinner-icon')).not.toBeNull();
    expect(host.querySelector('.toast-close')).toBeNull();
  });
});
