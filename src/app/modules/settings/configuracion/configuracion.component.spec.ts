import { ComponentFixture, TestBed, fakeAsync, flush, flushMicrotasks, tick } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject, NEVER, Observable, of, throwError } from 'rxjs';
import { AiProvidersService } from '@core/ai/ai-providers.service';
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
      'listModels',
      'updatePreferences',
      'disconnectConnection',
    ]);
    copilot.getConnection.and.returnValue(of(null));
    copilot.listModels.and.returnValue(of({ models: [{ id: 'modelo-a', displayName: 'Modelo A' }] }));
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
      (s) => component.sectionSummary(s),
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
    expect(Object.entries(component.accordionOpen).filter(([, isOpen]) => isOpen)).toEqual([['cells', true]]);
    component.toggleSection('cells');
    expect(Object.values(component.accordionOpen)).not.toContain(true);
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
    expect(component.accordionOpen.prompts).toBeTrue();
    expect(component.accordionOpen.azure).toBeFalse();
  }));

  it('con ?seccion=qaPrompts abre los del Agente de QA y los guarda aparte', fakeAsync(() => {
    query = { seccion: 'qaPrompts' };
    open();
    tick(100);
    expect(component.accordionOpen.qaPrompts).toBeTrue();
    expect(text()).toContain('Prompts del Agente de QA');
    void component.qaPrompts.save();
    flushMicrotasks();
    expect(qaPrompts.save).toHaveBeenCalledOnceWith([PROMPTS[1]]);
    expect(prompts.save).not.toHaveBeenCalled();
    expect(component.qaPrompts.infoMessage).toContain('chat del Agente de QA');
  }));

  describe('Azure DevOps', () => {
    it('valida los datos y guarda la conexión sin conservar el PAT', fakeAsync(() => {
      open();
      component.saveConnection();
      expect(component.errorMessage).toBe('Debes ingresar un PAT para guardar o reemplazar la conexión.');
      component.organization = ' ';
      component.saveConnection();
      expect(component.errorMessage).toBe('La organización es obligatoria.');
      azure.saveConnection.and.returnValue(of(AZURE));
      component.organization = ' OrgPruebas ';
      component.personalAccessToken = ' pat-falso ';
      component.saveConnection();
      expect(azure.saveConnection).toHaveBeenCalledOnceWith({
        organization: 'OrgPruebas',
        personalAccessToken: 'pat-falso',
      });
      expect(component.personalAccessToken).toBe('');
      expect(component.infoMessage).toBe('Conexión guardada y validada correctamente.');
      expect([component.azureStatusLabel, component.azureStatusTone]).toEqual(['Conectado', 'success']);
    }));

    it('muestra el mensaje del servidor si falla', fakeAsync(() => {
      open();
      component.personalAccessToken = 'pat-falso';
      azure.saveConnection.and.returnValue(apiError('PAT sin permisos'));
      component.saveConnection();
      expect(toast.error).toHaveBeenCalledWith('PAT sin permisos');
      azure.saveConnection.and.returnValue(throwError(() => null));
      component.saveConnection();
      expect(component.errorMessage).toBe('No se pudo completar la operación con Azure DevOps.');
      expect(component.isBusy).toBeFalse();
    }));

    it('traduce cada estado de la conexión', fakeAsync(() => {
      open();
      const labels = (['disconnected', 'expired', 'invalid'] as const).map((status) => {
        component.connection = { ...AZURE, status };
        return [component.azureStatusLabel, component.azureStatusTone];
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
      expect(component.disconnectConfirmTitle).toBe('Desconectar Azure DevOps');
      component.closeDisconnectConfirm();
      component.confirmDisconnect();
      expect(azure.disconnectConnection).not.toHaveBeenCalled();
      component.requestDisconnect('azure');
      component.confirmDisconnect();
      expect(azure.disconnectConnection).toHaveBeenCalledOnceWith('OrgPruebas');
      expect(component.infoMessage).toBe('Conexión de Azure DevOps desconectada.');
    }));
  });

  describe('GitHub Models (Copilot)', () => {
    beforeEach(() => spyOn(window, 'open'));

    it('conectado y activo se usa como proveedor; al apagarlo vuelve a DeepSeek', fakeAsync(() => {
      copilot.getConnection.and.returnValue(of(COPILOT));
      open();
      expect(providers.setActiveProvider).toHaveBeenCalledOnceWith('github-models');
      expect(component.githubModels.length).toBe(1);
      expect([component.githubStatusLabel, component.githubStatusTone]).toEqual(['Conectado', 'success']);
      providers.getActiveProviderId.and.returnValue('github-models');
      copilot.updatePreferences.and.returnValue(of({ ...COPILOT, enabled: false }));
      component.githubEnabled = false;
      component.onGithubEnabledChange();
      expect(copilot.updatePreferences).toHaveBeenCalledOnceWith({ enabled: false, selectedModel: 'modelo-a' });
      expect(providers.setActiveProvider).toHaveBeenCalledWith('deepseek');
      expect([component.githubStatusLabel, component.githubStatusTone]).toEqual(['Inactivo', 'warning']);
    }));

    describe('esfuerzo del modelo', () => {
      const models = [
        { id: 'auto', displayName: 'Automático' },
        { id: 'modelo-a', displayName: 'A', efforts: ['low', 'medium', 'xhigh'], defaultEffort: 'medium' },
        { id: 'modelo-b', displayName: 'B' },
      ];
      const openWith = (efforts?: Record<string, string>) => {
        copilot.getConnection.and.returnValue(of(COPILOT));
        copilot.listModels.and.returnValue(of({ models, efforts }));
        open();
      };

      it('ofrece solo los niveles que admite el modelo y marca el predeterminado', fakeAsync(() => {
        openWith();
        expect(component.githubEffortOptions.map((option) => option.label)).toEqual([
          'Bajo',
          'Medio (predeterminado)',
          'Muy alto',
        ]);
        expect(component.githubEffort).toBe('medium');
        component.githubSelectedModel = 'modelo-b';
        expect(component.githubEffortOptions).toEqual([]);
      }));

      it('cada modelo recuerda su nivel y descarta uno que ya no admite', fakeAsync(() => {
        openWith({ 'modelo-a': 'xhigh', 'modelo-b': 'high' });
        expect(component.githubEffort).toBe('xhigh');
        component.githubSelectedModel = 'modelo-b';
        expect(component.githubEffort).toBe('');
      }));

      it('guarda el nivel elegido y, si falla, vuelve al anterior', fakeAsync(() => {
        openWith();
        copilot.updatePreferences.and.returnValue(of(COPILOT));
        component.onGithubEffortChange('low');
        expect(copilot.updatePreferences).toHaveBeenCalledOnceWith({
          enabled: true,
          selectedModel: 'modelo-a',
          effort: 'low',
        });
        expect(component.githubEffort).toBe('low');
        copilot.updatePreferences.and.returnValue(throwError(() => new Error('sin red')));
        component.onGithubEffortChange('xhigh');
        expect(component.githubEffort).toBe('low');
      }));

      it('«Automático» no deja elegirlo, lo explica y no cuenta como modelo', fakeAsync(() => {
        openWith();
        component.githubSelectedModel = 'auto';
        expect(component.githubIsAutomatic).toBeTrue();
        expect(component.githubEffortOptions).toEqual([]);
        expect(component.githubModelCount).toBe(2);
      }));
    });

    it('si el modelo guardado ya no existe elige el primero', fakeAsync(() => {
      copilot.getConnection.and.returnValue(of({ ...COPILOT, selectedModel: 'retirado' }));
      open();
      expect(component.githubSelectedModel).toBe('modelo-a');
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
      component.connectWithGithub();
      expect(window.open).toHaveBeenCalledWith('https://gh.local', '_blank', 'noopener,noreferrer');
      expect(component.githubUserCode).toBe('ABCD-1');
      tick(5000);
      expect(component.githubConnecting).toBeTrue();
      tick(6999);
      expect(copilot.devicePoll).toHaveBeenCalledTimes(1);
      tick(1);
      expect(copilot.devicePoll).toHaveBeenCalledTimes(2);
      expect(component.githubConnecting).toBeFalse();
      expect(component.githubConnection?.id).toBe('gh-1');
      expect(toast.success).toHaveBeenCalledWith('Conectado con GitHub Copilot.');
    }));

    it('el código vence, se cancela o falla', fakeAsync(() => {
      open();
      const start = { deviceCode: 'd', userCode: 'X', verificationUri: 'u', expiresIn: 5, interval: 6 };
      copilot.deviceStart.and.returnValue(of(start));
      component.connectWithGithub();
      tick(6000);
      expect(component.githubErrorMessage).toContain('El código expiró');
      component.connectWithGithub();
      component.cancelGithubConnect();
      tick(10_000);
      expect(copilot.devicePoll).not.toHaveBeenCalled();
      copilot.deviceStart.and.returnValue(apiError('sin red'));
      component.connectWithGithub();
      expect(component.githubErrorMessage).toBe('sin red');
      expect(component.isGithubBusy).toBeFalse();
    }));

    it('al desconectar vuelve a DeepSeek', fakeAsync(() => {
      copilot.getConnection.and.returnValues(of(COPILOT), of(null));
      copilot.disconnectConnection.and.returnValue(of({ success: true }) as Observable<never>);
      open();
      providers.getActiveProviderId.and.returnValue('github-models');
      component.requestDisconnect('github');
      component.confirmDisconnect();
      expect(providers.setActiveProvider).toHaveBeenCalledWith('deepseek');
      expect(component.githubStatusLabel).toBe('No configurado');
    }));
  });

  describe('GitHub como origen del código', () => {
    it('exige organización y token, guarda y no conserva el token', fakeAsync(() => {
      open();
      component.saveGithubCode();
      expect(component.githubCodeError).toContain('Indica la organización');
      component.githubCodeOwner = ' org-codigo ';
      component.saveGithubCode();
      expect(component.githubCodeError).toBe('El token de GitHub es obligatorio.');
      repos.saveGithubConnection.and.returnValue(
        of({ ...CODE, login: 'qa', repositories: 4, sample: ['a', 'b', 'c', 'd'] }),
      );
      component.githubCodeToken = 'token-falso';
      component.githubCodeFilter = ' APP001_ ';
      component.saveGithubCode();
      expect(repos.saveGithubConnection).toHaveBeenCalledOnceWith({
        owner: 'org-codigo',
        repoFilter: 'APP001_',
        token: 'token-falso',
        enabled: true,
      });
      expect(component.githubCodeToken).toBe('');
      expect(component.githubCodeInfo).toBe('Conexión validada como qa: 4 repositorio(s) visibles (p. ej. a, b, c).');
    }));

    it('deduce el prefijo del índice, indexa los pendientes y reporta los que fallan', fakeAsync(() => {
      repos.getGithubConnection.and.returnValue(of(CODE));
      open();
      expect(component.indexPrefix).toBe('APP001_');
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
      void component.buildCodeIndex();
      flushMicrotasks();
      expect(repos.getIndexPlan).toHaveBeenCalledWith(['APP001_']);
      expect(repos.refreshIndexRepo.calls.allArgs()).toEqual([['APP001_a'], ['APP001_b']]);
      expect(component.indexProgress).toMatch(/^Listo en \d+ s: 1 repo\(s\) indexado\(s\); con error: APP001_b\.$/);
      expect(component.indexBusy).toBeFalse();
      component.indexPrefix = '';
      void component.checkCodeIndex();
      expect(component.indexError).toContain('Indica el prefijo');
    }));

    it('token rechazado y desconexión', fakeAsync(() => {
      repos.getGithubConnection.and.returnValue(of({ ...CODE, status: 'expired' as const }));
      open();
      expect([component.githubCodeStatusLabel, component.githubCodeStatusTone]).toEqual(['Token rechazado', 'error']);
      repos.disconnectGithub.and.returnValue(of({ success: true }));
      component.disconnectGithubCode();
      expect(component.githubCode).toBeNull();
      expect(component.githubCodeInfo).toContain('Conexión de GitHub eliminada');
      repos.disconnectGithub.and.returnValue(NEVER);
      component.disconnectGithubCode();
      expect(component.githubCodeBusy).toBeTrue();
    }));
  });

  describe('parámetros globales', () => {
    it('separa el equipo en filas, detecta cambios y guarda', fakeAsync(() => {
      open();
      expect(component.teamRows).toEqual([
        { role: 'Analista – TCS', name: 'Ana' },
        { role: 'Líder', name: 'Luis' },
      ]);
      expect(component.generalDirty).toBeFalse();
      component.addTeamRow();
      expect(component.generalDirty).toBeFalse();
      component.teamRows[2] = { role: 'QA', name: 'Eva' };
      expect(component.generalDirty).toBeTrue();
      void component.saveGeneralSectionsConfig();
      flushMicrotasks();
      expect(general.saveConfig).toHaveBeenCalledOnceWith({
        repositoryLink: 'https://repo.local',
        teamContent: 'Analista – TCS: Ana\nLíder: Luis\nQA: Eva',
        planTitleTemplate: 'Plan {HU} {SPRINT}',
      });
      expect(component.generalInfoMessage).toBe('Parámetros guardados en tu cuenta.');
      expect(component.generalDirty).toBeFalse();
    }));

    it('valida los campos y avisa si solo quedó en el navegador', fakeAsync(() => {
      open();
      const save = () => {
        void component.saveGeneralSectionsConfig();
        flushMicrotasks();
        return component.generalErrorMessage;
      };
      component.teamRows = [{ role: 'QA', name: '' }];
      expect(save()).toBe('Completa el rol y el nombre del integrante 1.');
      component.removeTeamRow(0);
      expect(component.teamRows).toEqual([{ role: '', name: '' }]);
      expect(save()).toBe('Agrega al menos un integrante al equipo de trabajo.');
      component.repositoryLink = ' ';
      expect(save()).toBe('El repositorio de pruebas es obligatorio.');
      expect(general.saveConfig).not.toHaveBeenCalled();
      component.repositoryLink = 'r';
      component.teamRows = [{ role: 'QA', name: 'Eva' }];
      general.saveConfig.and.resolveTo({ config: GENERAL, savedToDatabase: false, error: 'rls' });
      expect(save()).toContain('Se guardaron solo en este navegador');
    }));

    it('los datos que llegan de la base no pisan lo que se está editando', fakeAsync(() => {
      open();
      config$.next({ ...GENERAL, repositoryLink: 'bd-1' });
      expect(component.repositoryLink).toBe('bd-1');
      component.repositoryLink = 'editando';
      config$.next({ ...GENERAL, repositoryLink: 'bd-2' });
      expect(component.repositoryLink).toBe('editando');
      expect(component.generalStatusText).toContain('Valores por defecto');
      meta$.next({ source: 'local', updatedAt: null });
      expect(component.generalStatusText).toContain('solo en este navegador');
      meta$.next({ source: 'database', updatedAt: '2026-01-10T10:00:00Z' });
      expect(component.generalStatusText).toMatch(/^Guardado en tu cuenta · /);
    }));

    it('la plantilla del nombre muestra un ejemplo e inserta comodines', fakeAsync(() => {
      open();
      expect(component.planTitlePreview).toContain('7932235');
      component.planTitleTemplate = 'Plan ';
      component.insertPlanTitleToken('{HU}');
      flush();
      expect(component.planTitleTemplate).toBe('Plan {HU}');
    }));
  });

  it('células: quita vacías y repetidas, exige una y restaura', fakeAsync(() => {
    open();
    component.cellRows = [' Pagos ', '', 'PAGOS', 'Fury'];
    component.saveCellsConfig();
    flushMicrotasks();
    expect(cells.saveForCurrentUser).toHaveBeenCalledOnceWith(['Pagos', 'Fury']);
    expect(component.cellsInfoMessage).toBe('Lista de células guardada correctamente.');
    component.cellRows = [' '];
    component.saveCellsConfig();
    expect(component.cellsErrorMessage).toBe('Debes definir al menos una célula.');
    component.removeCellRow(0);
    expect(component.cellRows).toEqual(['']);
    component.confirmResetCells();
    flushMicrotasks();
    expect(component.cellRows).toEqual(['BASE']);
    cells.saveForCurrentUser.and.rejectWith(new Error('rls'));
    component.saveCellsConfig();
    flushMicrotasks();
    expect(component.cellsErrorMessage).toBe('rls');
    cells$.next(['Desde BD']);
    expect(component.cellRows).toEqual(['Desde BD']);
  }));

  it('matriz de riesgos: exige código y responsable y guarda sin espacios', fakeAsync(() => {
    open();
    void component.saveRiskMatrix();
    expect(component.riskErrorMessage).toBe('El código de aplicación y el responsable son obligatorios.');
    component.riskMatrix = { appCode: ' APP ', repositoryName: ' r ', repositoryTable: '', responsible: ' Ana ' };
    void component.saveRiskMatrix();
    flushMicrotasks();
    expect(settings.saveRiskMatrix).toHaveBeenCalledOnceWith({
      appCode: 'APP',
      repositoryName: 'r',
      repositoryTable: '',
      responsible: 'Ana',
    });
    expect(component.riskInfoMessage).toBe('Datos de la matriz de riesgos guardados.');
    settings.saveRiskMatrix.and.rejectWith(new Error('rls'));
    void component.saveRiskMatrix();
    flushMicrotasks();
    expect(component.riskErrorMessage).toBe('rls');
  }));

  it('prompts del agente: ordenar, agregar, validar, guardar y restaurar', fakeAsync(() => {
    open();
    const ids = () => component.huPrompts.rows.map((p) => p.id);
    component.huPrompts.move(0, -1);
    expect(ids()).toEqual(['p1', 'p2']);
    component.huPrompts.move(0, 1);
    expect(ids()).toEqual(['p2', 'p1']);
    component.huPrompts.add();
    void component.huPrompts.save();
    expect(component.huPrompts.errorMessage).toBe('El prompt 3 necesita nombre del botón y texto.');
    component.huPrompts.removeAt(2);
    void component.huPrompts.save();
    flushMicrotasks();
    expect(prompts.save).toHaveBeenCalledTimes(1);
    expect(component.huPrompts.infoMessage).toContain('Prompts guardados');
    void component.huPrompts.confirmReset();
    flushMicrotasks();
    expect(ids()).toEqual(['p1']);
    for (let i = 0; i < 20; i++) component.huPrompts.add();
    expect(component.huPrompts.rows.length).toBe(component.huPrompts.limits.maxPrompts);
  }));

  it('el botón de cada sección la abre desde la pantalla', fakeAsync(() => {
    open();
    button('Células').click();
    fixture.detectChanges();
    expect(component.accordionOpen.cells).toBeTrue();
    expect(text()).toContain('+ Agregar célula');
  }));
});
