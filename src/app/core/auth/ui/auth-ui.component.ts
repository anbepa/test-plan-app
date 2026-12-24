import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from '../auth.service';
import { describeError } from '@shared/utils/error-message';

@Component({
  selector: 'app-auth-ui',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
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
              <input
                data-testid="auth-input-password"
                type="password"
                [(ngModel)]="password"
                name="password"
                placeholder="••••••••"
                minlength="8"
                autocomplete="current-password"
                required
              />
            </label>

            <button data-testid="auth-btn-submit" type="submit" class="primary-btn" [disabled]="loading">
              {{ loading ? 'Verificando...' : 'Entrar al espacio de trabajo' }}
            </button>
          </form>

          @if (sessionEnded() && !errorMessage) {
            <p data-testid="auth-session-ended" class="message error" role="alert">Tu sesión terminó. Vuelve a ingresar para continuar.</p>
          }
          @if (errorMessage) {
            <p data-testid="auth-error" class="message error">{{ errorMessage }}</p>
          }
          @if (successMessage) {
            <p data-testid="auth-success" class="message success">{{ successMessage }}</p>
          }
        </section>
      </div>
    </section>
  `,
  styleUrls: ['./auth-ui.component.scss'],
})
export class AuthUiComponent {
  private readonly cdr = inject(ChangeDetectorRef);
  private authService = inject(AuthService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);

  private readonly destroyRef = inject(DestroyRef);

  protected readonly sessionEnded = this.authService.sessionEnded;
  loading = false;
  errorMessage = '';
  successMessage = '';

  username = '';
  password = '';

  constructor() {
    this.authService.user$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((user) => {
      if (user) {
        void this.navigateAfterAuth();
      }
    });
  }

  async submitLogin(): Promise<void> {
    this.errorMessage = '';
    this.successMessage = '';

    const usernameError = this.authService.validateUsername(this.username);
    if (usernameError) {
      this.errorMessage = usernameError;
      return;
    }

    if (this.password.trim().length < 8) {
      this.errorMessage = 'La contraseña debe tener al menos 8 caracteres.';
      return;
    }

    this.loading = true;
    try {
      await this.authService.signInWithUsername(this.username.trim(), this.password);
      this.markMobileOnboardingPending();
      await this.navigateAfterAuth();
    } catch (error) {
      this.errorMessage = describeError(error, 'No fue posible autenticarte.');
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  private async navigateAfterAuth(): Promise<void> {
    const redirectTo = this.route.snapshot.queryParamMap.get('redirectTo') || '/welcome';
    const safeRedirect = redirectTo === '/auth' ? '/welcome' : redirectTo;

    if (this.router.url !== safeRedirect) {
      await this.router.navigateByUrl(safeRedirect, { replaceUrl: true });
    }
  }

  private markMobileOnboardingPending(): void {
    if (typeof window === 'undefined') {
      return;
    }

    const isMobileViewport = window.innerWidth < 768;
    if (!isMobileViewport) {
      return;
    }

    window.sessionStorage.setItem('tp_mobile_onboarding_pending', '1');
  }
}
