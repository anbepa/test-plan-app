import { ComponentFixture, TestBed, fakeAsync, flush, flushMicrotasks, tick } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject, NEVER, Observable, of, throwError } from 'rxjs';
import { AiProvidersService } from '@core/ai/ai-providers.service';
import { CopilotModelService } from '@core/ai/copilot-model.service';
import type { AgentPrompt } from '@domain/models/agent-prompts/agent-prompt.model';
import { HuAgentPromptsService } from '@core/ai/hu-agent-prompts.service';
import { QaAgentPromptsService } from '@core/ai/qa-agent/qa-agent-prompts.service';
import { AzureDevOpsIntegrationService } from '@infrastructure/driven-adapters/integrations/azure-devops-integration.service';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import { PlanSettingsService } from '@domain/usecases/plan/plan-settings.service';
import { EMPTY_RISK_MATRIX } from '@domain/usecases/plan/risk-matrix';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import {
  GeneralSectionsConfig,
  GeneralSectionsConfigService,
  GeneralSectionsMeta,
} from '@domain/usecases/settings-sync/general-sections-config.service';
import { ToastService } from '@core/services/toast.service';
import { AzureDevOpsConnectionResponse } from '@domain/models/azure-devops.model';
import { GithubCodeConnection } from '@domain/models/code-agent.model';
import { GitHubModelsConnectionResponse } from '@domain/models/github-models.model';
import { ConfiguracionComponent } from './configuracion.component';

const AZURE: AzureDevOpsConnectionResponse = {
  id: 'az-1',
  organization: 'OrgPruebas',
  status: 'connected',
  tokenHint: '…abcd',
  lastValidatedAt: '2026-01-10T10:00:00Z',
};
const COPILOT: GitHubModelsConnectionResponse = {
  id: 'gh-1',
  status: 'connected',
  tokenHint: '…wxyz',
  enabled: true,
  selectedModel: 'modelo-a',
  lastValidatedAt: null,
};
const CODE: GithubCodeConnection = {
  id: 'code-1',
  owner: 'org-codigo',
  repoFilter: 'APP001_web, OTRA_',
  enabled: true,
  status: 'connected',
  tokenHint: '…1234',
  lastValidatedAt: null,
};
const GENERAL: GeneralSectionsConfig = {
  repositoryLink: 'https://repo.local',
  teamContent: 'Analista – TCS: Ana\nLíder: Luis',
  planTitleTemplate: 'Plan {HU} {SPRINT}',
};
const PROMPTS: AgentPrompt[] = [
  { id: 'p1', label: 'Uno', text: 'texto 1' },
  { id: 'p2', label: 'Dos', text: 'texto 2' },
];
const apiError = (message: string) => throwError(() => ({ error: { message } }));

describe('ConfiguracionComponent (caracterización)', () => {
  let fixture: ComponentFixture<ConfiguracionComponent>;
  let component: ConfiguracionComponent;
  let azure: jasmine.SpyObj<AzureDevOpsIntegrationService>;
  let copilot: jasmine.SpyObj<GitHubModelsIntegrationService>;
  let copilotModel: jasmine.SpyObj<CopilotModelService>;
  let providers: jasmine.SpyObj<AiProvidersService>;
  let repos: jasmine.SpyObj<AzureReposService>;
  let general: { getConfig: jasmine.Spy; saveConfig: jasmine.Spy } & Record<string, unknown>;
  let config$: BehaviorSubject<GeneralSectionsConfig>;
  let meta$: BehaviorSubject<GeneralSectionsMeta>;
  let cells: { getCurrent: jasmine.Spy; getDefaults: jasmine.Spy; saveForCurrentUser: jasmine.Spy } & Record<
    string,
    unknown
  >;
  let cells$: BehaviorSubject<string[]>;
  let settings: jasmine.SpyObj<PlanSettingsService>;
  let prompts: jasmine.SpyObj<HuAgentPromptsService>;
  let qaPrompts: jasmine.SpyObj<QaAgentPromptsService>;
  let toast: jasmine.SpyObj<ToastService>;
  let query: Record<string, string>;

  const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

  function button(label: string): HTMLButtonElement {
    const found = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
      b.textContent?.trim().includes(label),
    );
    if (!found) throw new Error(`No hay botón "${label}"`);
    return found;
  }

  function open(): void {
    fixture = TestBed.createComponent(ConfiguracionComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    query = {};
    azure = jasmine.createSpyObj<AzureDevOpsIntegrationService>('AzureDevOpsIntegrationService', [
      'getConnection',
      'saveConnection',
      'disconnectConnection',
    ]);
    azure.getConnection.and.returnValue(of(null));
    copilot = jasmine.createSpyObj<GitHubModelsIntegrationService>('GitHubModelsIntegrationService', [
      'getConnection',
      'deviceStart',
      'devicePoll',
      'validateConnection',
      'updatePreferences',
      'disconnectConnection',
    ]);
    copilot.getConnection.and.returnValue(of(null));
    copilotModel = jasmine.createSpyObj<CopilotModelService>('CopilotModelService', ['load', 'clear']);
    providers = jasmine.createSpyObj<AiProvidersService>('AiProvidersService', [
      'setActiveProvider',
      'getActiveProviderId',
    ]);
    providers.getActiveProviderId.and.returnValue('deepseek');
    repos = jasmine.createSpyObj<AzureReposService>('AzureReposService', [
      'getGithubConnection',
      'saveGithubConnection',
      'disconnectGithub',
      'getIndexPlan',
      'refreshIndexRepo',
    ]);
    repos.getGithubConnection.and.returnValue(of(null));
    config$ = new BehaviorSubject(GENERAL);
    meta$ = new BehaviorSubject<GeneralSectionsMeta>({ source: 'defaults', updatedAt: null });
    general = {
      config$,
      meta$,
      getConfig: jasmine.createSpy('getConfig').and.returnValue(GENERAL),
      saveConfig: jasmine
        .createSpy('saveConfig')
        .and.callFake(async (config: GeneralSectionsConfig) => ({ config, savedToDatabase: true })),
    };
    cells$ = new BehaviorSubject(['Pagos', 'Cartera']);
    cells = {
      cells$,
      getCurrent: jasmine.createSpy('getCurrent').and.returnValue(['Pagos', 'Cartera']),
      getDefaults: jasmine.createSpy('getDefaults').and.returnValue(['BASE']),
      saveForCurrentUser: jasmine.createSpy('saveForCurrentUser').and.callFake(async (list: string[]) => list),
      resetForCurrentUser: async () => ['BASE'],
    };
    settings = jasmine.createSpyObj<PlanSettingsService>('PlanSettingsService', ['loadRiskMatrix', 'saveRiskMatrix']);
    settings.loadRiskMatrix.and.resolveTo({ ...EMPTY_RISK_MATRIX, appCode: 'APP001' });
    settings.saveRiskMatrix.and.resolveTo();
    prompts = jasmine.createSpyObj<HuAgentPromptsService>('HuAgentPromptsService', ['load', 'save', 'reset'], {
      defaults: PROMPTS,
    });
    prompts.load.and.resolveTo(PROMPTS);
    prompts.save.and.callFake(async (rows) => rows);
    prompts.reset.and.resolveTo([PROMPTS[0]]);
    qaPrompts = jasmine.createSpyObj<QaAgentPromptsService>('QaAgentPromptsService', ['load', 'save', 'reset'], {
      defaults: PROMPTS,
    });
    qaPrompts.load.and.resolveTo([PROMPTS[1]]);
    qaPrompts.save.and.callFake(async (rows) => rows);
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);

    await TestBed.configureTestingModule({
      imports: [ConfiguracionComponent],
      providers: [
        { provide: AzureDevOpsIntegrationService, useValue: azure },
        { provide: GitHubModelsIntegrationService, useValue: copilot },
        { provide: CopilotModelService, useValue: copilotModel },
        { provide: AiProvidersService, useValue: providers },
        { provide: AzureReposService, useValue: repos },
        { provide: GeneralSectionsConfigService, useValue: general },
        { provide: CellsConfigService, useValue: cells },
        { provide: PlanSettingsService, useValue: settings },
        { provide: HuAgentPromptsService, useValue: prompts },
        { provide: QaAgentPromptsService, useValue: qaPrompts },
        { provide: ToastService, useValue: toast },
        {
          provide: ActivatedRoute,
          useFactory: () => ({ snapshot: { queryParamMap: convertToParamMap(query) } }),
        },
      ],
    }).compileComponents();
  });

  it('muestra los grupos y el resumen de cada sección; solo una abierta a la vez', fakeAsync(() => {
    open();
    expect(text()).toContain('Conexiones');
    expect(text()).toContain('Datos de los planes');
    const summary = (['azure', 'githubCode', 'github', 'global', 'cells', 'risk', 'prompts', 'qaPrompts'] as const).map(
      (s) => component.summaries()[s],
    );
    expect(summary).toEqual([
      'Sin configurar',
      'Sin configurar',
      'Sin conectar',
      '2 integrantes',
      '2 células',
      'APP001',
      '2 prompts',
      '1 prompt',
    ]);
    component.toggleSection('cells');
    expect(component.openSection()).toBe('cells');
    component.toggleSection('cells');
    expect(component.openSection()).toBeNull();
  }));

  it('todas las secciones se dibujan con sus datos', fakeAsync(() => {
    azure.getConnection.and.returnValue(of(AZURE));
    copilot.getConnection.and.returnValue(of(COPILOT));
    repos.getGithubConnection.and.returnValue(of(CODE));
    open();
    expect(text()).toContain('OrgPruebas');
    for (const [section, expected] of [
      ['githubCode', 'Índice de código del aplicativo'],
      ['github', 'GitHub Models (Copilot)'],
      ['global', '+ Agregar integrante'],
      ['cells', '+ Agregar célula'],
      ['risk', 'Matriz de riesgos'],
      ['prompts', 'Ver escenarios de prueba'],
      ['qaPrompts', '+ Agregar prompt'],
    ] as const) {
      component.toggleSection(section);
      fixture.detectChanges();
      expect(text()).toContain(expected);
    }
    flush();
  }));

  it('con ?seccion=prompts abre los prompts del agente', fakeAsync(() => {
    query = { seccion: 'prompts' };
    open();
    tick(100);
    expect(component.openSection()).toBe('prompts');
  }));

  it('con ?seccion=qaPrompts abre los del Agente de QA y los guarda aparte', fakeAsync(() => {
    query = { seccion: 'qaPrompts' };
    open();
    tick(100);
    expect(component.openSection()).toBe('qaPrompts');
    expect(text()).toContain('Prompts del Agente de QA');
    void component.qaPrompts.save();
    flushMicrotasks();
    expect(qaPrompts.save).toHaveBeenCalledOnceWith([PROMPTS[1]]);
    expect(prompts.save).not.toHaveBeenCalled();
    expect(component.qaPrompts.infoMessage()).toContain('chat del Agente de QA');
  }));

  describe('Azure DevOps', () => {
    it('valida los datos y guarda la conexión sin conservar el PAT', fakeAsync(() => {
      open();
      component.azure.saveConnection();
      expect(component.azure.errorMessage()).toBe('Debes ingresar un PAT para guardar o reemplazar la conexión.');
      component.azure.organization.set(' ');
      component.azure.saveConnection();
      expect(component.azure.errorMessage()).toBe('La organización es obligatoria.');
      azure.saveConnection.and.returnValue(of(AZURE));
      component.azure.organization.set(' OrgPruebas ');
      component.azure.personalAccessToken.set(' pat-falso ');
      component.azure.saveConnection();
      expect(azure.saveConnection).toHaveBeenCalledOnceWith({
        organization: 'OrgPruebas',
        personalAccessToken: 'pat-falso',
      });
      expect(component.azure.personalAccessToken()).toBe('');
      expect(component.azure.infoMessage()).toBe('Conexión guardada y validada correctamente.');
      expect([component.azure.azureStatusLabel(), component.azure.azureStatusTone()]).toEqual(['Conectado', 'success']);
    }));

    it('el panel dice qué falta y confirma al guardar', fakeAsync(() => {
      open();
      component.openSection.set('azure');
      fixture.detectChanges();
      button('Guardar y validar').click();
      fixture.detectChanges();
      expect(text()).toContain('Debes ingresar un PAT para guardar o reemplazar la conexión.');
      azure.saveConnection.and.returnValue(of(AZURE));
      component.azure.personalAccessToken.set('pat-falso');
      button('Guardar y validar').click();
      fixture.detectChanges();
      expect(text()).not.toContain('Debes ingresar un PAT');
      expect(text()).toContain('Conexión guardada y validada correctamente.');
    }));

    it('muestra el mensaje del servidor si falla', fakeAsync(() => {
      open();
      component.azure.personalAccessToken.set('pat-falso');
      azure.saveConnection.and.returnValue(apiError('PAT sin permisos'));
      component.azure.saveConnection();
      expect(toast.error).toHaveBeenCalledWith('PAT sin permisos');
      azure.saveConnection.and.returnValue(throwError(() => null));
      component.azure.saveConnection();
      expect(component.azure.errorMessage()).toBe('No se pudo completar la operación con Azure DevOps.');
      expect(component.azure.isBusy()).toBeFalse();
    }));

    it('traduce cada estado de la conexión', fakeAsync(() => {
      open();
      const labels = (['disconnected', 'expired', 'invalid'] as const).map((status) => {
        component.azure.connection.set({ ...AZURE, status });
        return [component.azure.azureStatusLabel(), component.azure.azureStatusTone()];
      });
      expect(labels).toEqual([
        ['Pendiente', 'warning'],
        ['PAT vencido', 'danger'],
        ['PAT inválido', 'danger'],
      ]);
    }));

    it('desconecta solo tras confirmar', fakeAsync(() => {
      azure.getConnection.and.returnValue(of(AZURE));
      azure.disconnectConnection.and.returnValue(of({ success: true }) as Observable<never>);
      open();
      component.requestDisconnect('azure');
      expect(component.disconnectConfirmTitle()).toBe('Desconectar Azure DevOps');
      component.closeDisconnectConfirm();
      component.confirmDisconnect();
      expect(azure.disconnectConnection).not.toHaveBeenCalled();
      component.requestDisconnect('azure');
      component.confirmDisconnect();
      expect(azure.disconnectConnection).toHaveBeenCalledOnceWith('OrgPruebas');
      expect(component.azure.infoMessage()).toBe('Conexión de Azure DevOps desconectada.');
    }));
  });

  describe('GitHub Models (Copilot)', () => {
    beforeEach(() => spyOn(window, 'open'));

    it('conectado y activo se usa como proveedor; al apagarlo vuelve a DeepSeek', fakeAsync(() => {
      copilot.getConnection.and.returnValue(of(COPILOT));
      open();
      expect(providers.setActiveProvider).toHaveBeenCalledOnceWith('github-models');
      expect([component.copilot.githubStatusLabel(), component.copilot.githubStatusTone()]).toEqual([
        'Conectado',
        'success',
      ]);
      providers.getActiveProviderId.and.returnValue('github-models');
      copilot.updatePreferences.and.returnValue(of({ ...COPILOT, enabled: false }));
      component.copilot.githubEnabled.set(false);
      component.copilot.onGithubEnabledChange();
      expect(copilot.updatePreferences).toHaveBeenCalledOnceWith({ enabled: false });
      expect(providers.setActiveProvider).toHaveBeenCalledWith('deepseek');
      expect([component.copilot.githubStatusLabel(), component.copilot.githubStatusTone()]).toEqual([
        'Inactivo',
        'warning',
      ]);
    }));

    it('con la cuenta conectada dice que el modelo se elige en el chat', fakeAsync(() => {
      copilot.getConnection.and.returnValue(of(COPILOT));
      open();
      component.toggleSection('github');
      fixture.detectChanges();
      const note = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="settings-hint-github-model"]');
      expect(note?.textContent).toContain('bajo la caja de texto');
      expect(note?.querySelector('a')?.getAttribute('href')).toBe('/agente-qa');
    }));

    it('autoriza por código: consulta hasta que GitHub confirma', fakeAsync(() => {
      open();
      copilot.deviceStart.and.returnValue(
        of({ deviceCode: 'dev', userCode: 'ABCD-1', verificationUri: 'https://gh.local', expiresIn: 900, interval: 5 }),
      );
      copilot.devicePoll.and.returnValues(
        of({ pending: true, slowDown: true }),
        of({ pending: false, connection: COPILOT }),
      );
      component.copilot.connectWithGithub();
      expect(window.open).toHaveBeenCalledWith('https://gh.local', '_blank', 'noopener,noreferrer');
      expect(component.copilot.githubUserCode()).toBe('ABCD-1');
      tick(5000);
      expect(component.copilot.githubConnecting()).toBeTrue();
      tick(6999);
      expect(copilot.devicePoll).toHaveBeenCalledTimes(1);
      tick(1);
      expect(copilot.devicePoll).toHaveBeenCalledTimes(2);
      expect(component.copilot.githubConnecting()).toBeFalse();
      expect(component.copilot.githubConnection()?.id).toBe('gh-1');
      // Primera conexión: queda en uso y con un modelo elegido.
      expect(copilot.devicePoll.calls.mostRecent().args).toEqual(['dev', { enabled: true }]);
      expect(copilotModel.load).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith('Conectado con GitHub Copilot.');
    }));

    it('el código vence, se cancela o falla', fakeAsync(() => {
      open();
      const start = { deviceCode: 'd', userCode: 'X', verificationUri: 'u', expiresIn: 5, interval: 6 };
      copilot.deviceStart.and.returnValue(of(start));
      component.copilot.connectWithGithub();
      tick(6000);
      expect(component.copilot.githubErrorMessage()).toContain('El código expiró');
      component.copilot.connectWithGithub();
      component.copilot.cancelGithubConnect();
      tick(10_000);
      expect(copilot.devicePoll).not.toHaveBeenCalled();
      copilot.deviceStart.and.returnValue(apiError('sin red'));
      component.copilot.connectWithGithub();
      expect(component.copilot.githubErrorMessage()).toBe('sin red');
      expect(component.copilot.isGithubBusy()).toBeFalse();
    }));

    it('al desconectar vuelve a DeepSeek', fakeAsync(() => {
      copilot.getConnection.and.returnValues(of(COPILOT), of(null));
      copilot.disconnectConnection.and.returnValue(of({ success: true }) as Observable<never>);
      open();
      providers.getActiveProviderId.and.returnValue('github-models');
      component.requestDisconnect('github');
      component.confirmDisconnect();
      expect(providers.setActiveProvider).toHaveBeenCalledWith('deepseek');
      expect(copilotModel.clear).toHaveBeenCalled();
      expect(component.copilot.githubStatusLabel()).toBe('No configurado');
    }));
  });

  describe('GitHub como origen del código', () => {
    it('exige organización y token, guarda y no conserva el token', fakeAsync(() => {
      open();
      component.code.saveGithubCode();
      expect(component.code.githubCodeError()).toContain('Indica la organización');
      component.code.githubCodeOwner.set(' org-codigo ');
      component.code.saveGithubCode();
      expect(component.code.githubCodeError()).toBe('El token de GitHub es obligatorio.');
      repos.saveGithubConnection.and.returnValue(
        of({ ...CODE, login: 'qa', repositories: 4, sample: ['a', 'b', 'c', 'd'] }),
      );
      component.code.githubCodeToken.set('token-falso');
      component.code.githubCodeFilter.set(' APP001_ ');
      component.code.saveGithubCode();
      expect(repos.saveGithubConnection).toHaveBeenCalledOnceWith({
        owner: 'org-codigo',
        repoFilter: 'APP001_',
        token: 'token-falso',
        enabled: true,
      });
      expect(component.code.githubCodeToken()).toBe('');
      expect(component.code.githubCodeInfo()).toBe(
        'Conexión validada como qa: 4 repositorio(s) visibles (p. ej. a, b, c).',
      );
    }));

    it('deduce el prefijo del índice, indexa los pendientes y reporta los que fallan', fakeAsync(() => {
      repos.getGithubConnection.and.returnValue(of(CODE));
      open();
      expect(component.codeIndex.indexPrefix()).toBe('APP001_');
      const plan = { repos: 2, indexedRepos: 0, files: 0, lastIndexedAt: null };
      repos.getIndexPlan.and.returnValues(
        of({
          ...plan,
          pending: [
            { repo: 'APP001_a', reason: 'nuevo' },
            { repo: 'APP001_b', reason: 'nuevo' },
          ],
        }),
        of({ ...plan, indexedRepos: 1, pending: [] }),
      );
      repos.refreshIndexRepo.and.callFake((repo) => (repo === 'APP001_b' ? apiError('x') : of({ results: [] })));
      void component.codeIndex.buildCodeIndex();
      flushMicrotasks();
      expect(repos.getIndexPlan).toHaveBeenCalledWith(['APP001_']);
      expect(repos.refreshIndexRepo.calls.allArgs()).toEqual([['APP001_a'], ['APP001_b']]);
      expect(component.codeIndex.indexProgress()).toMatch(
        /^Listo en \d+ s: 1 repo\(s\) indexado\(s\); con error: APP001_b\.$/,
      );
      expect(component.codeIndex.indexBusy()).toBeFalse();
      component.codeIndex.indexPrefix.set('');
      void component.codeIndex.checkCodeIndex();
      expect(component.codeIndex.indexError()).toContain('Indica el prefijo');
    }));

    it('token rechazado y desconexión', fakeAsync(() => {
      repos.getGithubConnection.and.returnValue(of({ ...CODE, status: 'expired' as const }));
      open();
      expect([component.code.githubCodeStatusLabel(), component.code.githubCodeStatusTone()]).toEqual([
        'Token rechazado',
        'error',
      ]);
      repos.disconnectGithub.and.returnValue(of({ success: true }));
      component.code.disconnectGithubCode();
      expect(component.code.githubCode()).toBeNull();
      expect(component.code.githubCodeInfo()).toContain('Conexión de GitHub eliminada');
      repos.disconnectGithub.and.returnValue(NEVER);
      component.code.disconnectGithubCode();
      expect(component.code.githubCodeBusy()).toBeTrue();
    }));
  });

  describe('parámetros globales', () => {
    it('separa el equipo en filas, detecta cambios y guarda', fakeAsync(() => {
      open();
      expect(component.params.teamRows()).toEqual([
        { role: 'Analista – TCS', name: 'Ana' },
        { role: 'Líder', name: 'Luis' },
      ]);
      expect(component.params.generalDirty()).toBeFalse();
      component.params.addTeamRow();
      expect(component.params.generalDirty()).toBeFalse();
      component.params.updateTeamRow(2, { role: 'QA', name: 'Eva' });
      expect(component.params.generalDirty()).toBeTrue();
      void component.params.saveGeneralSectionsConfig();
      flushMicrotasks();
      expect(general.saveConfig).toHaveBeenCalledOnceWith({
        repositoryLink: 'https://repo.local',
        teamContent: 'Analista – TCS: Ana\nLíder: Luis\nQA: Eva',
        planTitleTemplate: 'Plan {HU} {SPRINT}',
      });
      expect(component.params.generalInfoMessage()).toBe('Parámetros guardados en tu cuenta.');
      expect(component.params.generalDirty()).toBeFalse();
    }));

    it('valida los campos y avisa si solo quedó en el navegador', fakeAsync(() => {
      open();
      const save = () => {
        void component.params.saveGeneralSectionsConfig();
        flushMicrotasks();
        return component.params.generalErrorMessage();
      };
      component.params.teamRows.set([{ role: 'QA', name: '' }]);
      expect(save()).toBe('Completa el rol y el nombre del integrante 1.');
      component.params.removeTeamRow(0);
      expect(component.params.teamRows()).toEqual([{ role: '', name: '' }]);
      expect(save()).toBe('Agrega al menos un integrante al equipo de trabajo.');
      component.params.repositoryLink.set(' ');
      expect(save()).toBe('El repositorio de pruebas es obligatorio.');
      expect(general.saveConfig).not.toHaveBeenCalled();
      component.params.repositoryLink.set('r');
      component.params.teamRows.set([{ role: 'QA', name: 'Eva' }]);
      general.saveConfig.and.resolveTo({ config: GENERAL, savedToDatabase: false, error: 'rls' });
      expect(save()).toContain('Se guardaron solo en este navegador');
    }));

    it('los datos que llegan de la base no pisan lo que se está editando', fakeAsync(() => {
      open();
      config$.next({ ...GENERAL, repositoryLink: 'bd-1' });
      expect(component.params.repositoryLink()).toBe('bd-1');
      component.params.repositoryLink.set('editando');
      config$.next({ ...GENERAL, repositoryLink: 'bd-2' });
      expect(component.params.repositoryLink()).toBe('editando');
      expect(component.params.generalStatusText()).toContain('Valores por defecto');
      meta$.next({ source: 'local', updatedAt: null });
      expect(component.params.generalStatusText()).toContain('solo en este navegador');
      meta$.next({ source: 'database', updatedAt: '2026-01-10T10:00:00Z' });
      expect(component.params.generalStatusText()).toMatch(/^Guardado en tu cuenta · /);
    }));

    it('la plantilla del nombre muestra un ejemplo e inserta comodines', fakeAsync(() => {
      open();
      expect(component.params.planTitlePreview()).toContain('7932235');
      component.params.planTitleTemplate.set('Plan ');
      component.toggleSection('global');
      fixture.detectChanges();
      flush();
      const input: HTMLInputElement = fixture.nativeElement.querySelector('#planTitleTemplate');
      input.setSelectionRange(5, 5);
      fixture.nativeElement.querySelector('[data-testid="settings-btn-insert-token"]').click();
      fixture.detectChanges();
      flush();
      expect(component.params.planTitleTemplate()).toBe('Plan {HU}');
    }));
  });

  it('células: quita vacías y repetidas, exige una y restaura', fakeAsync(() => {
    open();
    component.cells.cellRows.set([' Pagos ', '', 'PAGOS', 'Fury']);
    component.cells.saveCellsConfig();
    flushMicrotasks();
    expect(cells.saveForCurrentUser).toHaveBeenCalledOnceWith(['Pagos', 'Fury']);
    expect(component.cells.cellsInfoMessage()).toBe('Lista de células guardada correctamente.');
    component.cells.cellRows.set([' ']);
    component.cells.saveCellsConfig();
    expect(component.cells.cellsErrorMessage()).toBe('Debes definir al menos una célula.');
    component.cells.removeCellRow(0);
    expect(component.cells.cellRows()).toEqual(['']);
    component.cells.confirmResetCells();
    flushMicrotasks();
    expect(component.cells.cellRows()).toEqual(['BASE']);
    cells.saveForCurrentUser.and.rejectWith(new Error('rls'));
    component.cells.saveCellsConfig();
    flushMicrotasks();
    expect(component.cells.cellsErrorMessage()).toBe('rls');
    cells$.next(['Desde BD']);
    expect(component.cells.cellRows()).toEqual(['Desde BD']);
  }));

  it('matriz de riesgos: exige código y responsable y guarda sin espacios', fakeAsync(() => {
    open();
    void component.risk.saveRiskMatrix();
    expect(component.risk.riskErrorMessage()).toBe('El código de aplicación y el responsable son obligatorios.');
    component.risk.riskMatrix.set({
      appCode: ' APP ',
      repositoryName: ' r ',
      repositoryTable: '',
      responsible: ' Ana ',
    });
    void component.risk.saveRiskMatrix();
    flushMicrotasks();
    expect(settings.saveRiskMatrix).toHaveBeenCalledOnceWith({
      appCode: 'APP',
      repositoryName: 'r',
      repositoryTable: '',
      responsible: 'Ana',
    });
    expect(component.risk.riskInfoMessage()).toBe('Datos de la matriz de riesgos guardados.');
    settings.saveRiskMatrix.and.rejectWith(new Error('rls'));
    void component.risk.saveRiskMatrix();
    flushMicrotasks();
    expect(component.risk.riskErrorMessage()).toBe('rls');
  }));

  it('prompts del agente: ordenar, agregar, validar, guardar y restaurar', fakeAsync(() => {
    open();
    const ids = () => component.huPrompts.rows().map((p) => p.id);
    component.huPrompts.move(0, -1);
    expect(ids()).toEqual(['p1', 'p2']);
    component.huPrompts.move(0, 1);
    expect(ids()).toEqual(['p2', 'p1']);
    component.huPrompts.add();
    void component.huPrompts.save();
    expect(component.huPrompts.errorMessage()).toBe('El prompt 3 necesita nombre del botón y texto.');
    component.huPrompts.removeAt(2);
    void component.huPrompts.save();
    flushMicrotasks();
    expect(prompts.save).toHaveBeenCalledTimes(1);
    expect(component.huPrompts.infoMessage()).toContain('Prompts guardados');
    void component.huPrompts.confirmReset();
    flushMicrotasks();
    expect(ids()).toEqual(['p1']);
    for (let i = 0; i < 20; i++) component.huPrompts.add();
    expect(component.huPrompts.rows().length).toBe(component.huPrompts.limits.maxPrompts);
  }));

  it('el botón de cada sección la abre desde la pantalla', fakeAsync(() => {
    open();
    button('Células').click();
    fixture.detectChanges();
    expect(component.openSection()).toBe('cells');
    expect(text()).toContain('+ Agregar célula');
  }));
});
