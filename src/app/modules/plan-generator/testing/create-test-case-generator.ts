import { ChangeDetectorRef, ElementRef, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TestCaseGeneratorComponent } from '../test-case-generator/test-case-generator.component';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { ToastService } from '@core/services/toast.service';
import { AzureDevOpsIntegrationService } from '@infrastructure/driven-adapters/integrations/azure-devops-integration.service';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { CodeExplorerAgentService } from '@core/ai/code-explorer-agent.service';
import { CriteriaNormalizerService } from '@core/ai/criteria-normalizer.service';
import { HuAgentService } from '@core/ai/hu-agent.service';
import { ScenarioGenerationService } from '@core/ai/scenario-generation.service';

export interface TestCaseGeneratorDeps {
  aiService?: unknown;
  platformId?: string;
  cdr?: unknown;
  elementRef?: unknown;
  toast?: unknown;
  azureDevOps?: unknown;
  cellsConfig?: unknown;
  azureRepos?: unknown;
  codeAgent?: unknown;
  criteriaNormalizer?: unknown;
  ngZone?: unknown;
  /** Opcional: si no se indica se usa el servicio real (con el AiUnifiedService simulado). */
  scenarioGeneration?: unknown;
  /** Opcional: por defecto no hay memoria del agente de la HU (null). */
  huAgent?: unknown;
}

/**
 * Crea el componente con dependencias simuladas usando `inject()` dentro de un
 * contexto de inyección (reemplaza la instanciación por constructor).
 */
export function createTestCaseGenerator(deps: TestCaseGeneratorDeps = {}): TestCaseGeneratorComponent {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: AiUnifiedService, useValue: deps.aiService ?? { getActiveProviderName: () => 'mock' } },
      { provide: PLATFORM_ID, useValue: deps.platformId ?? 'browser' },
      {
        provide: ChangeDetectorRef,
        useValue: deps.cdr ?? { markForCheck: () => {}, detectChanges: () => {}, detach: () => {} },
      },
      { provide: ElementRef, useValue: deps.elementRef ?? { nativeElement: document.createElement('div') } },
      {
        provide: ToastService,
        useValue: deps.toast ?? { success: () => {}, error: () => {}, warning: () => {}, info: () => {} },
      },
      { provide: AzureDevOpsIntegrationService, useValue: deps.azureDevOps ?? {} },
      { provide: CellsConfigService, useValue: deps.cellsConfig ?? {} },
      { provide: AzureReposService, useValue: deps.azureRepos ?? {} },
      { provide: CodeExplorerAgentService, useValue: deps.codeAgent ?? {} },
      { provide: CriteriaNormalizerService, useValue: deps.criteriaNormalizer ?? {} },
      { provide: HuAgentService, useValue: deps.huAgent ?? null },
      ...(deps.scenarioGeneration ? [{ provide: ScenarioGenerationService, useValue: deps.scenarioGeneration }] : []),
    ],
  });
  const component = TestBed.runInInjectionContext(() => new TestCaseGeneratorComponent());
  // NgZone no se puede sobreescribir en TestBed sin romper el scheduler de Angular.
  (component as unknown as { ngZone: unknown }).ngZone = deps.ngZone ?? {
    run: (fn: () => unknown) => fn(),
    runOutsideAngular: (fn: () => unknown) => fn(),
  };
  return component;
}
