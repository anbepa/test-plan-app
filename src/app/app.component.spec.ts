import { signal } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AiProvidersService } from '@core/ai/ai-providers.service';
import { AuthService, User } from '@core/auth/auth.service';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import { BehaviorSubject, of } from 'rxjs';
import { provideFakePorts } from '../testing/fake-ports';
import { AppComponent } from './app.component';

describe('AppComponent', () => {
  const user = (id: string) => ({ id, email: `${id}@correo.test`, user_metadata: { full_name: 'Ana Ruiz' } }) as User;
  let user$: BehaviorSubject<User | null>;
  let loading$: BehaviorSubject<boolean>;
  let signOut: jasmine.Spy;
  let github: jasmine.SpyObj<GitHubModelsIntegrationService>;
  let fixture: ComponentFixture<AppComponent>;
  let windowWidth: number;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const find = (selector: string): HTMLElement => host().querySelector<HTMLElement>(selector)!;
  const active = (): string | undefined => host().querySelector('.menu-link.active')?.textContent?.trim();

  function resizeTo(width: number): void {
    windowWidth = width;
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
  }

  function click(selector: string): void {
    find(selector).click();
    fixture.detectChanges();
  }

  beforeEach(() => {
    windowWidth = 1200;
    spyOnProperty(window, 'innerWidth').and.callFake(() => windowWidth);
    user$ = new BehaviorSubject<User | null>(null);
    loading$ = new BehaviorSubject(false);
    signOut = jasmine.createSpy('signOut').and.callFake(async () => user$.next(null));
    github = jasmine.createSpyObj<GitHubModelsIntegrationService>('GitHubModelsIntegrationService', {
      getConnection: of(null),
    });
    const providers = jasmine.createSpyObj<AiProvidersService>('AiProvidersService', {
      getActiveProviderId: 'deepseek',
      setActiveProvider: undefined,
      syncWith: undefined,
    });
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        ...provideFakePorts(),
        {
          provide: AuthService,
          useValue: {
            user$,
            loading$,
            signOut,
            sessionEnded: signal(false),
            getDisplayName: (u: User | null) => u?.user_metadata?.['full_name'] ?? '',
            getAvatarUrl: () => '',
          },
        },
        { provide: GitHubModelsIntegrationService, useValue: github },
        { provide: AiProvidersService, useValue: providers },
      ],
    });
    fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
  });

  it('consulta el proveedor de IA una sola vez por usuario aunque la sesión se anuncie varias veces', () => {
    for (let i = 0; i < 4; i++) user$.next(user('u1'));
    expect(github.getConnection).toHaveBeenCalledTimes(1);
    user$.next(user('u2'));
    expect(github.getConnection).toHaveBeenCalledTimes(2);
    user$.next(null);
    user$.next(user('u2'));
    expect(github.getConnection).toHaveBeenCalledTimes(3);
  });

  it('muestra la carga, después el ingreso y con sesión el menú con el usuario', () => {
    loading$.next(true);
    fixture.detectChanges();
    expect(host().textContent).toContain('Cargando sesión...');
    loading$.next(false);
    fixture.detectChanges();
    expect(find('app-auth-ui')).not.toBeNull();
    user$.next(user('ana'));
    fixture.detectChanges();
    expect(host().querySelector('app-auth-ui')).toBeNull();
    expect(find('.sidebar-user').textContent).toContain('Ana Ruiz');
    expect(find('.user-avatar-fallback').textContent?.trim()).toBe('A');
  });

  it('si la sesión tarda, lo explica y deja reintentar', fakeAsync(() => {
    loading$.next(true);
    fixture.detectChanges();
    expect(find('[data-testid="session-btn-retry"]')).toBeNull();
    tick(6000);
    fixture.detectChanges();
    expect(host().textContent).toContain('cierra otras pestañas');
    expect(find('[data-testid="session-btn-retry"]')).not.toBeNull();
    loading$.next(false);
    fixture.detectChanges();
    expect(find('.auth-loading')).toBeNull();
  }));

  it('marca en el menú la pantalla abierta; ejecutar un plan pertenece a "Ejecución manual"', fakeAsync(() => {
    user$.next(user('ana'));
    const go = (url: string): string | undefined => {
      void TestBed.inject(Router).navigateByUrl(url);
      tick();
      fixture.detectChanges();
      return active();
    };
    expect(go('/viewer?id=7')).toBe('Ver planes de prueba');
    expect(go('/viewer/hu/7')).toBe('Ver planes de prueba');
    expect(go('/preview/7')).toBe('Ver planes de prueba');
    expect(go('/viewer/execute-plan/7')).toBe('Ejecución manual');
    expect(go('/configuracion')).toBe('Configuración');
    expect(go('/welcome')).toBeUndefined();
  }));

  it('en móvil la cabecera dice en qué sección estás', fakeAsync(() => {
    user$.next(user('u1'));
    resizeTo(390);
    const title = (): string => find('[data-testid="menu-title-section"]').textContent!.trim();
    void TestBed.inject(Router).navigateByUrl('/viewer/execute-plan');
    tick();
    fixture.detectChanges();
    expect(title()).toBe('Ejecución manual');
    void TestBed.inject(Router).navigateByUrl('/welcome');
    tick();
    fixture.detectChanges();
    expect(title()).toBe('Gestor de Planes de Prueba');
  }));

  it('en escritorio se abre con el puntero o se deja fijo; en móvil se abre encima y se cierra al elegir', () => {
    user$.next(user('ana'));
    fixture.detectChanges();
    expect(find('aside').classList).toContain('collapsed');
    find('aside').dispatchEvent(new MouseEvent('mouseenter'));
    fixture.detectChanges();
    expect(find('aside').classList).toContain('temporary-expanded');
    find('aside').dispatchEvent(new MouseEvent('mouseleave'));
    click('[data-testid="menu-btn-toggle-sidebar"]');
    expect(find('aside').classList).not.toContain('collapsed');
    expect(find('main').classList).toContain('sidebar-expanded');

    resizeTo(390);
    expect(find('main').classList).not.toContain('sidebar-expanded');
    click('[data-testid="menu-btn-toggle-mobile"]');
    expect(find('aside').classList).toContain('open');
    click('.menu-link');
    expect(find('aside').classList).not.toContain('open');
  });

  it('al cerrar sesión vuelve al ingreso aunque la llamada falle', fakeAsync(() => {
    spyOn(console, 'error');
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    user$.next(user('ana'));
    fixture.detectChanges();
    navigate.calls.reset();
    signOut.and.rejectWith(new Error('sin red'));
    click('[data-testid="menu-btn-logout"]');
    expect(find('[data-testid="menu-btn-logout"]').textContent).toContain('Cerrando sesión...');
    tick();
    expect(navigate).toHaveBeenCalledOnceWith('/auth');
  }));
});
