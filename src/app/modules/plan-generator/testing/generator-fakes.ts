import { Provider } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { CodeExplorerAgentService } from '@core/ai/code-explorer-agent.service';
import { CriteriaNormalizerService } from '@core/ai/criteria-normalizer.service';
import type { StreamEvent } from '@core/ai/deepseek-client.service';
import { HuAgentService } from '@core/ai/hu-agent.service';
import { ScenarioGenerationService } from '@core/ai/scenario-generation.service';
import { ToastService } from '@core/services/toast.service';
import { GithubCodeConnection, WorkItemChangeGroup } from '@domain/models/code-agent.model';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import { AzureDevOpsIntegrationService } from '@infrastructure/driven-adapters/integrations/azure-devops-integration.service';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { CODE_AGENT_EVENTS, buildGeneratedScenarios } from '../../../../testing/fixtures/ai-response.fixture';
import { IMPORTED_HU } from '../../../../testing/fixtures/hu.fixture';

export const GROUP: WorkItemChangeGroup = {
  kind: 'pr',
  projectId: 'org',
  repositoryId: 'repo-saldo',
  repositoryName: 'saldo-service',
  targetBranch: 'develop',
  sourceBranches: ['feature/7632264'],
  prs: [{ id: 12, title: 'Saldo', status: 'merged', sourceBranch: 'feature/7632264', targetBranch: 'develop' }],
  commits: [{ sha: 'abc' }],
  lastDate: null,
  lastCommit: 'abcdef0123456789',
  files: [{ path: 'src/SaldoService.java', changeType: 'edit', baseCommit: 'a', targetCommit: 'b' }],
  alsoMergedInto: [],
};
export const NORMALIZED =
  '- **CA-01** Se muestra el saldo disponible.\n- **CA-02** Cuenta bloqueada.\n- **CA-03** Mensaje al cliente.';
export const GITHUB_OK = {
  id: 'g',
  owner: 'org',
  status: 'connected',
  enabled: true,
} as unknown as GithubCodeConnection;

/** Servicios del generador simulados: la HU se importa, tiene un PR y la IA responde con dos casos. */
export class GeneratorFakes {
  /** Respuesta de la IA: la prueba decide cuándo llega. */
  stream = new Subject<StreamEvent>();
  readonly cells$ = new BehaviorSubject(['BRAINSTORM', 'PAGOS']);
  readonly ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', {
    getActiveProviderName: 'DeepSeek (por defecto)',
    generateTestCasesSmartStream: undefined,
    refineTestCasesDirectStream: undefined,
  });
  readonly azure = jasmine.createSpyObj<AzureDevOpsIntegrationService>('AzureDevOpsIntegrationService', {
    importUserStory: of(IMPORTED_HU),
  });
  readonly repos = jasmine.createSpyObj<AzureReposService>('AzureReposService', {
    getGithubConnection: of(null),
    listProjects: of([{ id: 'org', name: 'org' }]),
    listRepositories: of([{ id: 'repo-saldo', name: 'saldo-service', defaultBranch: 'develop' }]),
    listBranches: of(['develop', 'current', 'feature/x', 'feature/y'].map((name) => ({ name, commitId: `c-${name}` }))),
    getLinkedBranches: of([]),
    getWorkItemChanges: of({ workItemId: IMPORTED_HU.id, groups: [GROUP] }),
    warmAppIndex: undefined,
  });
  readonly agent = jasmine.createSpyObj<CodeExplorerAgentService>('CodeExplorerAgentService', {
    explore: of(...CODE_AGENT_EVENTS),
  });
  readonly normalizer = jasmine.createSpyObj<CriteriaNormalizerService>('CriteriaNormalizerService', {
    normalize: Promise.resolve(NORMALIZED),
    doubts: [],
  });
  readonly scenarios = jasmine.createSpyObj<ScenarioGenerationService>('ScenarioGenerationService', [
    'buildGenerated',
    'buildRefined',
    'repairCoverage',
  ]);
  readonly huAgent = jasmine.createSpyObj<HuAgentService>('HuAgentService', {
    saveTechnicalContext: Promise.resolve(),
  });
  readonly toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);

  readonly providers: Provider[] = [
    provideRouter([]) as unknown as Provider,
    { provide: AiUnifiedService, useValue: this.ai },
    { provide: AzureDevOpsIntegrationService, useValue: this.azure },
    { provide: AzureReposService, useValue: this.repos },
    { provide: CodeExplorerAgentService, useValue: this.agent },
    { provide: CriteriaNormalizerService, useValue: this.normalizer },
    { provide: ScenarioGenerationService, useValue: this.scenarios },
    { provide: HuAgentService, useValue: this.huAgent },
    { provide: ToastService, useValue: this.toast },
    { provide: CellsConfigService, useValue: { cells$: this.cells$ } },
  ];

  constructor() {
    this.ai.generateTestCasesSmartStream.and.callFake(() => this.stream);
    this.ai.refineTestCasesDirectStream.and.callFake(() => this.stream);
    this.scenarios.buildGenerated.and.callFake(() => buildGeneratedScenarios());
  }
}
