import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from '../auth.service';
import { describeError } from '@shared/utils/error-message';

@Component({
  selector: 'app-auth-ui',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <section class="auth-wrapper">
      <div class="auth-shell">
        <section class="auth-hero">
          <span class="eyebrow">Test Plan Manager</span>
          <h1>Generador de planes de prueba</h1>
          <p class="subtitle">
            Agiliza la generación de planes de prueba y el diseño de escenarios con IA, alineados con las buenas
            prácticas de ISTQB.
          </p>

          <div class="hero-points">
            <div class="hero-point">
              <span class="hero-point-icon">✦</span>
              <span>Crea y administra planes de prueba en un flujo simple y centralizado.</span>
            </div>
            <div class="hero-point">
              <span class="hero-point-icon">✦</span>
              <span>Define escenarios y casos de prueba con apoyo de IA para acelerar tu trabajo.</span>
            </div>
            <div class="hero-point">
              <span class="hero-point-icon">✦</span>
              <span>Mantén trazabilidad y consulta la información de tus planes en un solo lugar.</span>
            </div>
          </div>
        </section>

        <section class="auth-card">
          <div class="auth-card-header">
            <span class="auth-badge">Acceso seguro</span>
            <h2 data-testid="auth-title">Iniciar sesión</h2>
            <p class="auth-description">
              Ingresa tu nombre de usuario y contraseña para acceder a tu espacio de trabajo.
            </p>
          </div>

          <form class="auth-form" (ngSubmit)="submitLogin()">
            <label>
              Nombre de usuario
              <div class="input-with-prefix">
                <span class="input-prefix">&#64;</span>
                <input
                  data-testid="auth-input-username"
                  type="text"
                  [(ngModel)]="username"
                  name="username"
                  placeholder="mi_usuario"
                  autocomplete="username"
                  autocapitalize="none"
                  spellcheck="false"
                  maxlength="20"
                  required
                />
              </div>
            </label>

            <label>
              Contraseña
              <div class="password-field">
                <input
                  data-testid="auth-input-password"
                  [type]="showPassword() ? 'text' : 'password'"
                  [(ngModel)]="password"
                  name="password"
                  placeholder="••••••••"
                  minlength="8"
                  autocomplete="current-password"
                  autocapitalize="none"
                  spellcheck="false"
                  required
                />
                <button
                  data-testid="auth-btn-toggle-password"
                  type="button"
                  class="password-toggle"
                  [attr.aria-pressed]="showPassword()"
                  aria-label="Mostrar la contraseña"
                  (click)="showPassword.set(!showPassword())"
                >
                  {{ showPassword() ? 'Ocultar' : 'Mostrar' }}
                </button>
              </div>
            </label>

            <button data-testid="auth-btn-submit" type="submit" class="primary-btn" [disabled]="isLoading()">
              {{ isLoading() ? 'Verificando...' : 'Entrar al espacio de trabajo' }}
            </button>
          </form>

          @if (sessionEnded() && !errorMessage()) {
            <p data-testid="auth-session-ended" class="message error" role="alert">
              Tu sesión terminó. Vuelve a ingresar para continuar.
            </p>
          }
          @if (errorMessage()) {
            <p data-testid="auth-error" class="message error">{{ errorMessage() }}</p>
          }
        </section>
      </div>
    </section>
  `,
  styleUrls: ['./auth-ui.component.scss'],
})
export class AuthUiComponent {
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly sessionEnded = this.authService.sessionEnded;
  protected readonly username = signal('');
  protected readonly password = signal('');
  /** En el celular es fácil teclear mal la contraseña: el botón «Mostrar» deja revisarla. */
  protected readonly showPassword = signal(false);
  protected readonly isLoading = signal(false);
  protected readonly errorMessage = signal('');

  constructor() {
    this.authService.user$.pipe(takeUntilDestroyed()).subscribe((user) => {
      if (user) {
        void this.navigateAfterAuth();
      }
    });
  }

  protected async submitLogin(): Promise<void> {
    const username = this.username();
    const problem =
      this.authService.validateUsername(username) ||
      (this.password().trim().length < 8 ? 'La contraseña debe tener al menos 8 caracteres.' : '');
    this.errorMessage.set(problem);
    if (problem) return;

    this.isLoading.set(true);
    try {
      await this.authService.signInWithUsername(username.trim(), this.password());
      await this.navigateAfterAuth();
    } catch (error) {
      this.errorMessage.set(describeError(error, 'No fue posible autenticarte.'));
    } finally {
      this.isLoading.set(false);
    }
  }

  private async navigateAfterAuth(): Promise<void> {
    const redirectTo = this.route.snapshot.queryParamMap.get('redirectTo') || '/welcome';
    const safeRedirect = redirectTo === '/auth' ? '/welcome' : redirectTo;

    if (this.router.url !== safeRedirect) {
      await this.router.navigateByUrl(safeRedirect, { replaceUrl: true });
    }
  }
}
