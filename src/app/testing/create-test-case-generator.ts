import { ChangeDetectorRef, ElementRef, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TestCaseGeneratorComponent } from '../test-case-generator/test-case-generator.component';
import { AiUnifiedService } from '../services/ai/ai-unified.service';
import { ToastService } from '../services/core/toast.service';
import { AzureDevOpsIntegrationService } from '../services/integrations/azure-devops-integration.service';
import { CellsConfigService } from '../services/core/cells-config.service';
import { AzureReposService } from '../services/integrations/azure-repos.service';
import { CodeExplorerAgentService } from '../services/ai/code-explorer-agent.service';
import { CriteriaNormalizerService } from '../services/ai/criteria-normalizer.service';
import { HuAgentService } from '../services/ai/hu-agent.service';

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
      { provide: ChangeDetectorRef, useValue: deps.cdr ?? { markForCheck: () => {}, detectChanges: () => {}, detach: () => {} } },
      { provide: ElementRef, useValue: deps.elementRef ?? { nativeElement: document.createElement('div') } },
      { provide: ToastService, useValue: deps.toast ?? { success: () => {}, error: () => {}, warning: () => {}, info: () => {} } },
      { provide: AzureDevOpsIntegrationService, useValue: deps.azureDevOps ?? {} },
      { provide: CellsConfigService, useValue: deps.cellsConfig ?? {} },
      { provide: AzureReposService, useValue: deps.azureRepos ?? {} },
      { provide: CodeExplorerAgentService, useValue: deps.codeAgent ?? {} },
      { provide: CriteriaNormalizerService, useValue: deps.criteriaNormalizer ?? {} },
      { provide: HuAgentService, useValue: null },
    ],
  });
  const component = TestBed.runInInjectionContext(() => new TestCaseGeneratorComponent());
  // NgZone no se puede sobreescribir en TestBed sin romper el scheduler de Angular.
  (component as unknown as { ngZone: unknown }).ngZone =
    deps.ngZone ?? { run: (fn: () => unknown) => fn(), runOutsideAngular: (fn: () => unknown) => fn() };
  return component;
}
