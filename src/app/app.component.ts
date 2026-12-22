import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { Router, RouterOutlet, RouterLink, RouterLinkActive } from '@angular/router';
import { distinctUntilChanged, filter, map } from 'rxjs';
import type { AuthUser as User } from '@core/auth/auth-gateway.port';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DestroyRef, inject, OnInit } from '@angular/core';
import { ToastComponent } from '@core/layout/toast/toast.component';
import { AuthUiComponent } from '@core/auth/ui/auth-ui.component';
import { AuthService } from '@core/auth/auth.service';
import { GitHubModelsIntegrationService } from '@core/integrations/github-models-integration.service';
import { AiProvidersService } from '@core/ai/ai-providers.service';
import { TestPlanPort } from '@core/data/ports/test-plan.port';

interface MenuItem {
  icon: string;
  label: string;
  route?: string;
  subItems?: MenuItem[];
  expanded?: boolean;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    BackdropDirective,
    CommonModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    ToastComponent,
    AuthUiComponent,
  ],
  template: `
    @if (authService.loading$ | async) {
      <div class="auth-loading">Cargando sesión...</div>
    } @else {
      @if (isAuthenticated$ | async) {
        <div class="app-container">
          <app-toast></app-toast>

          @if (sidebarOpen && isMobile) {
            <div class="sidebar-overlay" appBackdrop (dismiss)="closeSidebar()"></div>
          }

          <aside
            class="sidebar"
            [class.collapsed]="!isSidebarExpandedView"
            [class.open]="sidebarOpen"
            [class.temporary-expanded]="temporaryExpanded && !sidebarExpanded && !isMobile"
            (mouseenter)="onSidebarHover()"
            (mouseleave)="onSidebarLeave()"
          >
            <nav class="sidebar-nav">
              <div class="logo-section">
                @if (isSidebarExpandedView) {
                  <a class="app-logo" routerLink="/welcome" (click)="closeSidebar()" aria-label="Ir al inicio">
                    <div class="logo-svg-wrap">
                      <svg width="38" height="38" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <rect width="64" height="64" rx="14" fill="#0071e3" />
                        <rect x="14" y="12" width="24" height="32" rx="3" fill="white" opacity="0.18" />
                        <rect x="14" y="12" width="24" height="32" rx="3" stroke="white" stroke-width="2" />
                        <line x1="19" y1="20" x2="32" y2="20" stroke="white" stroke-width="2" stroke-linecap="round" />
                        <line x1="19" y1="26" x2="32" y2="26" stroke="white" stroke-width="2" stroke-linecap="round" />
                        <line x1="19" y1="32" x2="27" y2="32" stroke="white" stroke-width="2" stroke-linecap="round" />
                        <circle cx="42" cy="43" r="12" fill="white" />
                        <path
                          d="M37 43l3.5 3.5L47 39"
                          stroke="#0071e3"
                          stroke-width="2.6"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </div>
                    <div class="logo-text-block">
                      <span class="logo-name">TestPlan</span>
                      <span class="logo-tagline">Gestor QA</span>
                    </div>
                  </a>
                }

                @if (!isSidebarExpandedView) {
                  <a class="logo-compact" routerLink="/welcome" (click)="closeSidebar()" aria-label="Ir al inicio">
                    <div class="logo-isotipo">
                      <svg width="32" height="32" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <rect width="64" height="64" rx="14" fill="#0071e3" />
                        <rect x="14" y="12" width="24" height="32" rx="3" fill="white" opacity="0.18" />
                        <rect x="14" y="12" width="24" height="32" rx="3" stroke="white" stroke-width="2" />
                        <line x1="19" y1="20" x2="32" y2="20" stroke="white" stroke-width="2" stroke-linecap="round" />
                        <line x1="19" y1="26" x2="32" y2="26" stroke="white" stroke-width="2" stroke-linecap="round" />
                        <circle cx="42" cy="43" r="12" fill="white" />
                        <path
                          d="M37 43l3.5 3.5L47 39"
                          stroke="#0071e3"
                          stroke-width="2.6"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </div>
                  </a>
                }
              </div>

              <div class="menu-header">
                <button
                  type="button"
                  class="menu-toggle-btn"
                  (click)="toggleSidebar()"
                  [attr.aria-label]="sidebarExpanded ? 'Contraer menú' : 'Expandir menú'"
                  [attr.title]="getCollapsedOnlyTitle(sidebarExpanded ? 'Contraer menú' : 'Expandir menú')"
                >
                  <span class="menu-toggle-icon">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        stroke-width="2"
                        d="M4 6h16M4 12h16M4 18h16"
                      />
                    </svg>
                  </span>
                  <span class="menu-toggle-label">{{ sidebarExpanded ? 'Contraer menú' : 'Expandir menú' }}</span>
                  <span class="menu-toggle-arrow">
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7" />
                    </svg>
                  </span>
                </button>
              </div>

              <ul class="menu-list">
                @for (item of menuItems; track item; let i = $index) {
                  <li class="menu-item">
                    @if (!item.subItems) {
                      <a
                        [routerLink]="item.route"
                        [class.active]="isMenuItemActive(item.route || '')"
                        class="menu-link"
                        (click)="onMenuItemClick()"
                        [attr.title]="getCollapsedOnlyTitle(item.label)"
                      >
                        <span class="menu-icon">
                          @if (i === 0) {
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
                              />
                            </svg>
                          }
                          @if (i === 1) {
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M5 6h4v4H5zM15 14h4v4h-4zM9 8h3a2 2 0 012 2v4a2 2 0 002 2M15 6h4v4h-4M17 10v4"
                              />
                            </svg>
                          }
                          @if (i === 2) {
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                              />
                            </svg>
                          }
                          @if (i === 3) {
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"
                              />
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                              />
                            </svg>
                          }
                          @if (i === 4) {
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M10.325 4.317a1.724 1.724 0 013.35 0 1.724 1.724 0 002.573 1.066 1.724 1.724 0 012.37 2.37 1.724 1.724 0 001.065 2.572 1.724 1.724 0 010 3.351 1.724 1.724 0 00-1.066 2.573 1.724 1.724 0 01-2.37 2.37 1.724 1.724 0 00-2.572 1.065 1.724 1.724 0 01-3.351 0 1.724 1.724 0 00-2.573-1.066 1.724 1.724 0 01-2.37-2.37 1.724 1.724 0 00-1.065-2.572 1.724 1.724 0 010-3.351 1.724 1.724 0 001.066-2.573 1.724 1.724 0 012.37-2.37 1.724 1.724 0 002.572-1.065z"
                              />
                              <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                              />
                            </svg>
                          }
                        </span>
                        <span class="menu-label">{{ item.label }}</span>
                      </a>
                    }

                    @if (item.subItems) {
                      <div class="menu-group">
                        <button
                          class="menu-link menu-parent"
                          (click)="toggleSubmenu(item)"
                          [attr.title]="getCollapsedOnlyTitle(item.label)"
                        >
                          <span class="menu-icon" [innerHTML]="item.icon"></span>
                          <span class="menu-label">{{ item.label }}</span>
                          <svg
                            class="submenu-arrow"
                            [class.expanded]="item.expanded"
                            xmlns="http://www.w3.org/2000/svg"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                          >
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
                          </svg>
                        </button>

                        @if (item.expanded) {
                          <ul class="submenu">
                            @for (subItem of item.subItems; track subItem) {
                              <li class="submenu-item">
                                <a
                                  [routerLink]="subItem.route"
                                  routerLinkActive="active"
                                  class="submenu-link"
                                  (click)="onMenuItemClick()"
                                >
                                  <span class="submenu-icon" [innerHTML]="subItem.icon"></span>
                                  <span class="submenu-label">{{ subItem.label }}</span>
                                </a>
                              </li>
                            }
                          </ul>
                        }
                      </div>
                    }
                  </li>
                }
              </ul>
            </nav>

            @if (authService.user$ | async; as user) {
              <div class="sidebar-user">
                <div class="user-row">
                  <div class="user-avatar-wrap">
                    @if (getAvatarUrl(user)) {
                      <img [src]="getAvatarUrl(user)" alt="Avatar" class="user-avatar" />
                    }
                    @if (!getAvatarUrl(user)) {
                      <div class="user-avatar-fallback">
                        {{ (getDisplayName(user) || user.email || '?')[0].toUpperCase() }}
                      </div>
                    }
                  </div>
                  <div class="user-meta">
                    <div class="user-name">{{ getDisplayName(user) }}</div>
                    <div class="user-email">{{ user.email }}</div>
                  </div>
                  <button
                    class="logout-btn"
                    (click)="logout()"
                    [disabled]="isLoggingOut"
                    [attr.aria-busy]="isLoggingOut"
                    [title]="isLoggingOut ? 'Cerrando sesión...' : 'Cerrar sesión'"
                  >
                    <span class="logout-icon" aria-hidden="true">
                      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          stroke-width="2"
                          d="M17 16l4-4m0 0l-4-4m4 4H9m4 8H7a2 2 0 01-2-2V6a2 2 0 012-2h6"
                        />
                      </svg>
                    </span>
                    <span class="logout-label">{{ isLoggingOut ? 'Cerrando sesión...' : 'Cerrar sesión' }}</span>
                  </button>
                </div>
              </div>
            }
          </aside>

          <header class="header">
            <button class="menu-toggle" (click)="toggleSidebarMobile()" aria-label="Toggle menu">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <span class="header-title">Gestor de Planes de Prueba</span>
          </header>

          <main
            class="main-content"
            [class.sidebar-expanded]="isSidebarExpandedView && !isMobile"
            [class.sidebar-collapsed]="!isSidebarExpandedView && !isMobile"
          >
            <router-outlet></router-outlet>
          </main>
        </div>
      } @else {
        <app-auth-ui></app-auth-ui>
      }
    }
  `,
  styleUrls: [
    './styles/sidebar.css',
    './styles/navigation.css',
    './styles/collapsed.css',
    './styles/mobile.css',
    './styles/extras.css',
  ],
})
export class AppComponent implements OnInit {
  authService = inject(AuthService);
  router = inject(Router);
  private readonly testPlans = inject(TestPlanPort);
  private readonly location = inject(Location);
  private githubModels = inject(GitHubModelsIntegrationService);
  private aiProviders = inject(AiProvidersService);

  private readonly destroyRef = inject(DestroyRef);
  title = 'test-plan-app';
  sidebarExpanded = false;
  sidebarOpen = false; // En móvil, sidebar cerrado por defecto
  isMobile = false;
  hoveredMenuItem: string | null = null; // Para controlar el hover en menú contraído
  temporaryExpanded = false; // Para expansión temporal en hover
  showOnboardingTip = false;
  isLoggingOut = false;
  recentPlans: any[] = [];

  readonly isAuthenticated$;

  get isSidebarExpandedView(): boolean {
    return this.isMobile || this.sidebarExpanded || this.temporaryExpanded;
  }

  constructor() {
    this.isAuthenticated$ = this.authService.user$.pipe(map((user) => !!user));

    this.authService.user$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((user) => {
      if (!user) {
        this.showOnboardingTip = false;
        return;
      }

      // Solo navegar a /welcome si el navegador está en la raíz. Se usa la URL real
      // (Location) y no router.url: al recargar, router.url aún vale '/' mientras
      // termina la primera navegación y mandaba a /welcome desde cualquier pantalla.
      const currentPath = this.location.path();
      if (currentPath === '' || currentPath === '/') {
        this.router.navigateByUrl('/welcome');
      }
    });

    // `user$` emite varias veces al cargar (sesión leída, restaurada, token renovado): se consulta
    // una sola vez por usuario.
    this.authService.user$
      .pipe(
        map((user) => user?.id),
        distinctUntilChanged(),
        filter(Boolean),
        takeUntilDestroyed(this.destroyRef),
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
    this.githubModels.getConnection().subscribe({
      next: (connection) => {
        if (connection?.enabled && connection.status === 'connected') {
          this.aiProviders.setActiveProvider('github-models');
        } else if (this.aiProviders.getActiveProviderId() === 'github-models') {
          this.aiProviders.setActiveProvider('deepseek');
        }
      },
      error: () => {
        /* sin conexión: se mantiene el proveedor actual */
      },
    });
  }

  private async loadRecentPlans(userId: string): Promise<void> {
    try {
      this.recentPlans = await this.testPlans.recentByUser(userId, 4);
    } catch {
      this.recentPlans = [];
    }
  }

  menuItems: MenuItem[] = [
    {
      icon: '',
      label: 'Generar planes de prueba',
      route: '/generator',
    },
    {
      icon: '',
      label: 'Ver planes de prueba',
      route: '/viewer',
    },
    {
      icon: '',
      label: 'Ejecución manual',
      route: '/manual-execution',
    },
    {
      icon: '',
      label: 'Agente de QA',
      route: '/agente-qa',
    },
    {
      icon: '',
      label: 'Configuración',
      route: '/configuracion',
    },
  ];

  isMenuItemActive(route: string): boolean {
    const url = this.router.url.split('?')[0];
    if (route === '/viewer') {
      // Only active for /viewer and its sub-routes EXCEPT /execute-plan
      return url === '/viewer' || (url.startsWith('/viewer/') && !url.startsWith('/viewer/execute-plan'));
    }
    if (route === '/manual-execution') {
      return url === '/manual-execution' || url.startsWith('/viewer/execute-plan');
    }
    return url === route || url.startsWith(route + '/');
  }

  // Método para manejar hover en elementos del menú
  onMenuItemHover(itemLabel: string | null): void {
    if (!this.sidebarExpanded && !this.isMobile) {
      this.hoveredMenuItem = itemLabel;
      this.temporaryExpanded = true;
    }
  }

  // Método para limpiar hover
  clearMenuItemHover(): void {
    this.hoveredMenuItem = null;
    this.temporaryExpanded = false;
  }

  // Método para manejar hover en toda la sidebar
  onSidebarHover(): void {
    if (!this.sidebarExpanded && !this.isMobile) {
      this.temporaryExpanded = true;
    }
  }

  // Método para limpiar hover de la sidebar
  onSidebarLeave(): void {
    if (!this.sidebarExpanded && !this.isMobile) {
      this.temporaryExpanded = false;
      this.hoveredMenuItem = null;
    }
  }

  ngOnInit(): void {
    this.checkIfMobile();
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => this.checkIfMobile());
    }
  }

  checkIfMobile(): void {
    if (typeof window === 'undefined') {
      return;
    }

    this.isMobile = window.innerWidth < 768;
    if (this.isMobile) {
      this.sidebarOpen = false;
    }
  }

  toggleSidebarMobile(): void {
    if (this.isMobile) {
      this.sidebarOpen = !this.sidebarOpen;
    }
  }

  toggleSidebar(): void {
    if (this.isMobile) {
      this.sidebarOpen = !this.sidebarOpen;
    } else {
      this.sidebarExpanded = !this.sidebarExpanded;
    }
  }

  closeSidebar(): void {
    if (this.isMobile) {
      this.sidebarOpen = false;
    }
  }

  onMenuItemClick(): void {
    this.closeSidebar();
  }

  getCollapsedOnlyTitle(text: string): string | null {
    return this.isSidebarExpandedView ? null : text;
  }

  toggleSubmenu(item: MenuItem): void {
    item.expanded = !item.expanded;
  }

  getDisplayName(user: User): string {
    return this.authService.getDisplayName(user);
  }

  getAvatarUrl(user: User): string {
    return this.authService.getAvatarUrl(user);
  }

  async logout(): Promise<void> {
    // Evitar dobles clics mientras se procesa el cierre de sesion.
    if (this.isLoggingOut) return;
    this.isLoggingOut = true;
    this.closeSidebar();

    try {
      await this.authService.signOut();
    } catch (err) {
      console.error('Error al cerrar sesion:', err);
    } finally {
      // Redirigir siempre al login, aunque la llamada remota haya fallado.
      this.isLoggingOut = false;
      this.router.navigateByUrl('/auth');
    }
  }

  showOnboarding(): void {
    this.showOnboardingTip = true;
    this.closeSidebar();
  }

  dismissOnboardingTip(): void {
    const currentUserId = this.authService.user?.id;
    if (currentUserId) {
      this.markOnboardingDismissed(currentUserId);
    }

    this.showOnboardingTip = false;
  }

  async goToGeneratorFromOnboarding(): Promise<void> {
    this.dismissOnboardingTip();
    await this.router.navigateByUrl('/generator');
  }

  async goToViewerFromOnboarding(): Promise<void> {
    this.dismissOnboardingTip();
    await this.router.navigateByUrl('/viewer');
  }

  private getOnboardingStorageKey(userId: string): string {
    return `tp_onboarding_seen_${userId}`;
  }

  private isOnboardingDismissed(userId: string): boolean {
    if (typeof window === 'undefined') {
      return true;
    }

    return window.localStorage.getItem(this.getOnboardingStorageKey(userId)) === '1';
  }

  private markOnboardingDismissed(userId: string): void {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(this.getOnboardingStorageKey(userId), '1');
  }

  private consumeMobileOnboardingPending(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }

    const key = 'tp_mobile_onboarding_pending';
    const pending = window.sessionStorage.getItem(key) === '1';
    if (pending) {
      window.sessionStorage.removeItem(key);
    }

    return pending;
  }
}
