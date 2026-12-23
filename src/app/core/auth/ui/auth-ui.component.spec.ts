import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { AuthService } from '@core/auth/auth.service';
import { AuthUiComponent } from './auth-ui.component';

describe('AuthUiComponent', () => {
  it('muestra el motivo y habilita de nuevo el botón cuando el ingreso falla', async () => {
    let reject!: (error: Error) => void;
    const auth = {
      user$: of(null),
      sessionEnded: signal(false),
      validateUsername: () => '',
      signInWithUsername: () => new Promise((_, no) => (reject = no)),
    };
    TestBed.configureTestingModule({
      imports: [AuthUiComponent],
      providers: [provideRouter([]), { provide: AuthService, useValue: auth }],
    });
    const fixture = TestBed.createComponent(AuthUiComponent);
    fixture.autoDetectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const type = (selector: string, value: string) => {
      const input = el.querySelector<HTMLInputElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    await fixture.whenStable();
    type('input[type=text]', 'ana');
    type('input[type=password]', 'clave-larga');
    const submit = el.querySelector<HTMLButtonElement>('button[type=submit]')!;
    submit.click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(submit.disabled).toBeTrue();

    reject(new Error('Usuario o contraseña incorrectos'));
    await new Promise((resolve) => setTimeout(resolve));
    expect(el.textContent).toContain('Usuario o contraseña incorrectos');
    expect(submit.disabled).toBeFalse();
  });

  it('explica por qué volvió al ingreso cuando la sesión terminó sola', () => {
    TestBed.configureTestingModule({
      imports: [AuthUiComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { user$: of(null), sessionEnded: signal(true) } },
      ],
    });
    const fixture = TestBed.createComponent(AuthUiComponent);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[role=alert]')?.textContent).toContain(
      'Tu sesión terminó',
    );
  });
});
