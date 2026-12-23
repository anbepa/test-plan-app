import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { AiProvidersService } from '@core/ai/ai-providers.service';
import { AuthService, User } from '@core/auth/auth.service';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import { provideFakePorts } from '../testing/fake-ports';
import { AppComponent } from './app.component';

describe('AppComponent', () => {
  it('consulta el proveedor de IA una sola vez por usuario aunque la sesión se anuncie varias veces', () => {
    const user$ = new BehaviorSubject<User | null>(null);
    const github = jasmine.createSpyObj<GitHubModelsIntegrationService>('GitHubModelsIntegrationService', [
      'getConnection',
    ]);
    github.getConnection.and.returnValue(of(null));
    const providers = jasmine.createSpyObj<AiProvidersService>('AiProvidersService', [
      'getActiveProviderId',
      'setActiveProvider',
    ]);
    providers.getActiveProviderId.and.returnValue('deepseek');
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        ...provideFakePorts(),
        { provide: AuthService, useValue: { user$, loading$: of(true), sessionEnded: signal(false) } },
        { provide: GitHubModelsIntegrationService, useValue: github },
        { provide: AiProvidersService, useValue: providers },
      ],
    });
    TestBed.createComponent(AppComponent);
    const user = (id: string) => ({ id }) as User;

    for (let i = 0; i < 4; i++) user$.next(user('u1'));
    expect(github.getConnection).toHaveBeenCalledTimes(1);
    user$.next(user('u2'));
    expect(github.getConnection).toHaveBeenCalledTimes(2);
    user$.next(null);
    user$.next(user('u2'));
    expect(github.getConnection).toHaveBeenCalledTimes(3);
  });
});
