import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { AiProvidersService } from '@core/ai/ai-providers.service';
import { AuthService } from '@core/auth/auth.service';
import { AuthUiComponent } from '@core/auth/ui/auth-ui.component';
import { ToastComponent } from '@core/layout/toast/toast.component';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { logError } from '@shared/utils/log-error';
import { distinctUntilChanged, filter, lastValueFrom, map, of, startWith, switchMap, tap, timer } from 'rxjs';

/** Desde cuándo se avisa que la sesión tarda. */
const SLOW_LOADING_MS = 6000;

const isMobileWidth = (): boolean => window.innerWidth < 768;

/** Marco de la aplicación: menú lateral, usuario y la pantalla abierta (o el ingreso, si no hay sesión). */
@Component({
  selector: 'app-root',
  imports: [BackdropDirective, RouterOutlet, RouterLink, ToastComponent, AuthUiComponent],
  templateUrl: './app.component.html',
  styleUrls: [
    './styles/sidebar.scss',
    './styles/navigation.scss',
    './styles/collapsed.scss',
    './styles/mobile.scss',
    './styles/extras.scss',
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:resize)': 'checkIfMobile()' },
})
export class AppComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly githubModels = inject(GitHubModelsIntegrationService);
  private readonly aiProviders = inject(AiProvidersService);

  protected readonly menuItems = [
    { label: 'Generar planes de prueba', route: '/generator' },
    { label: 'Ver planes de prueba', route: '/viewer' },
    { label: 'Ejecución manual', route: '/manual-execution' },
    { label: 'Agente de QA', route: '/agente-qa' },
    { label: 'Configuración', route: '/configuracion' },
  ];

  protected readonly isLoading = toSignal(this.auth.loading$);
  protected readonly loadingIsSlow = toSignal(
    this.auth.loading$.pipe(
      switchMap((loading) =>
        loading
          ? timer(SLOW_LOADING_MS).pipe(
              map(() => true),
              startWith(false),
            )
          : of(false),
      ),
    ),
  );
  protected readonly user = toSignal(this.auth.user$);
  protected readonly displayName = computed(() => this.auth.getDisplayName(this.user() ?? null));
  protected readonly avatarUrl = computed(() => this.auth.getAvatarUrl(this.user() ?? null));
  protected readonly isLoggingOut = signal(false);

  /** Menú fijo abierto (escritorio). */
  protected readonly sidebarExpanded = signal(false);
  /** Menú abierto mientras el puntero está encima (escritorio). */
  protected readonly temporaryExpanded = signal(false);
  /** Menú abierto sobre la pantalla (móvil). */
  protected readonly sidebarOpen = signal(false);
  protected readonly isMobile = signal(isMobileWidth());
  protected readonly isSidebarExpandedView = computed(
    () => this.isMobile() || this.sidebarExpanded() || this.temporaryExpanded(),
  );

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );

  /** Título de la cabecera en móvil: la sección abierta (el menú está plegado y no se ve cuál es). */
  protected readonly sectionTitle = computed(
    () => this.menuItems.find((item) => this.isMenuItemActive(item.route))?.label ?? 'Gestor de Planes de Prueba',
  );

  constructor() {
    // Solo navegar a /welcome si el navegador está en la raíz. Se usa la URL real
    // (Location) y no router.url: al recargar, router.url aún vale '/' mientras
    // termina la primera navegación y mandaba a /welcome desde cualquier pantalla.
    this.auth.user$.pipe(filter(Boolean), takeUntilDestroyed()).subscribe(() => {
      if (['', '/'].includes(this.location.path())) void this.router.navigateByUrl('/welcome');
    });

    // `user$` emite varias veces al cargar (sesión leída, restaurada, token renovado): se consulta
    // una sola vez por usuario.
    this.auth.user$
      .pipe(
        map((user) => user?.id),
        distinctUntilChanged(),
        filter(Boolean),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.syncAiProvider());
  }

  /**
   * El proveedor activo vive en localStorage y solo se actualizaba al tocar el
   * interruptor en Configuración: en otro navegador (o con otro usuario en el
   * mismo) el generador usaba DeepSeek aunque GitHub Models estuviera activo.
   * Se sincroniza con la conexión guardada en la BD al iniciar sesión.
   */
  private syncAiProvider(): void {
    const saved = this.githubModels.getConnection().pipe(
      tap((connection) => {
        if (connection?.enabled && connection.status === 'connected') {
          this.aiProviders.setActiveProvider('github-models');
        } else if (this.aiProviders.getActiveProviderId() === 'github-models') {
          this.aiProviders.setActiveProvider('deepseek');
        }
      }),
    );
    // Sin conexión se mantiene el proveedor actual.
    this.aiProviders.syncWith(lastValueFrom(saved, { defaultValue: null }));
  }

  protected reload(): void {
    window.location.reload();
  }

  protected isMenuItemActive(route: string): boolean {
    const url = this.url().split('?')[0];
    // Ejecutar un plan vive bajo /viewer, pero pertenece a "Ejecución manual".
    const isExecution = url.startsWith('/viewer/execute-plan');
    if (route === '/manual-execution' && isExecution) return true;
    if (route === '/viewer' && isExecution) return false;
    // "Previsualizar" un plan vive en /preview.
    if (route === '/viewer' && url.startsWith('/preview/')) return true;
    return url === route || url.startsWith(`${route}/`);
  }

  protected onSidebarHover(): void {
    if (!this.sidebarExpanded() && !this.isMobile()) this.temporaryExpanded.set(true);
  }

  protected onSidebarLeave(): void {
    if (!this.sidebarExpanded() && !this.isMobile()) this.temporaryExpanded.set(false);
  }

  protected checkIfMobile(): void {
    this.isMobile.set(isMobileWidth());
    this.closeSidebar();
  }

  protected toggleSidebarMobile(): void {
    if (this.isMobile()) this.sidebarOpen.update((isOpen) => !isOpen);
  }

  protected toggleSidebar(): void {
    if (this.isMobile()) this.toggleSidebarMobile();
    else this.sidebarExpanded.update((isExpanded) => !isExpanded);
  }

  protected closeSidebar(): void {
    if (this.isMobile()) this.sidebarOpen.set(false);
  }

  protected getCollapsedOnlyTitle(text: string): string | null {
    return this.isSidebarExpandedView() ? null : text;
  }

  protected async logout(): Promise<void> {
    // Evitar dobles clics mientras se procesa el cierre de sesion.
    if (this.isLoggingOut()) return;
    this.isLoggingOut.set(true);
    this.closeSidebar();
    try {
      await this.auth.signOut();
    } catch (error) {
      logError('Error al cerrar sesion', error);
    } finally {
      // Redirigir siempre al login, aunque la llamada remota haya fallado.
      this.isLoggingOut.set(false);
      void this.router.navigateByUrl('/auth');
    }
  }
}
