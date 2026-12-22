import { ComponentFixture, TestBed, discardPeriodicTasks, fakeAsync, flush, tick } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject, NEVER, Subject, of, throwError } from 'rxjs';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { CodeExplorerAgentService } from '@core/ai/code-explorer-agent.service';
import { CriteriaNormalizerService } from '@core/ai/criteria-normalizer.service';
import type { StreamEvent } from '@core/ai/deepseek-client.service';
import { HuAgentService } from '@core/ai/hu-agent.service';
import { ScenarioGenerationService } from '@core/ai/scenario-generation.service';
import { AzureDevOpsIntegrationService } from '@core/integrations/azure-devops-integration.service';
import { AzureReposService } from '@core/integrations/azure-repos.service';
import { CellsConfigService } from '@core/services/cells-config.service';
import { ToastService } from '@core/services/toast.service';
import { GithubCodeConnection, WorkItemChangeGroup } from '@shared/models/code-agent.model';
import { HUData } from '@shared/models/hu-data.model';
import {
  AI_STREAM_DONE,
  AI_STREAM_PARTIAL,
  CODE_AGENT_EVENTS,
  CODE_CONTEXT_WITH_COVERAGE,
  buildGeneratedScenarios,
} from '../../../../testing/fixtures/ai-response.fixture';
import { IMPORTED_HU, buildDetailedTestCases } from '../../../../testing/fixtures/hu.fixture';
import { TestCaseGeneratorComponent } from './test-case-generator.component';

const GROUP: WorkItemChangeGroup = {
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
const NORMALIZED =
  '- **CA-01** Se muestra el saldo disponible.\n- **CA-02** Cuenta bloqueada.\n- **CA-03** Mensaje al cliente.';
const GITHUB_OK = { id: 'g', owner: 'org', status: 'connected', enabled: true } as unknown as GithubCodeConnection;

describe('TestCaseGeneratorComponent (caracterización)', () => {
  let fixture: ComponentFixture<TestCaseGeneratorComponent>;
  let component: TestCaseGeneratorComponent;
  let ai: jasmine.SpyObj<AiUnifiedService>;
  let azure: jasmine.SpyObj<AzureDevOpsIntegrationService>;
  let repos: jasmine.SpyObj<AzureReposService>;
  let agent: jasmine.SpyObj<CodeExplorerAgentService>;
  let normalizer: jasmine.SpyObj<CriteriaNormalizerService>;
  let scenarios: jasmine.SpyObj<ScenarioGenerationService>;
  let huAgent: jasmine.SpyObj<HuAgentService>;
  let toast: jasmine.SpyObj<ToastService>;
  let cells$: BehaviorSubject<string[]>;
  let stream: Subject<StreamEvent>;
  let events: { generated: HUData[]; saved: HUData[]; cancelled: number; cells: string[] };

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => (host().textContent ?? '').replace(/\s+/g, ' ');

  function button(label: string): HTMLButtonElement {
    const found = Array.from(host().querySelectorAll('button')).find((b) => b.textContent?.trim().includes(label));
    if (!found) throw new Error(`No hay botón "${label}"`);
    return found;
  }

  function settle(ms = 0): void {
    tick(ms);
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
  }

  function click(label: string): void {
    button(label).click();
    settle();
  }

  function open(inputs: Record<string, unknown> = {}): void {
    fixture = TestBed.createComponent(TestCaseGeneratorComponent);
    component = fixture.componentInstance;
    events = { generated: [], saved: [], cancelled: 0, cells: [] };
    component.huGenerated.subscribe((hu) => events.generated.push(hu));
    component.huSaved.subscribe((hu) => events.saved.push(hu));
    component.generationCancelled.subscribe(() => events.cancelled++);
    component.cellNameChanged.subscribe((cell) => events.cells.push(cell));
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    settle();
  }

  /** Importa la HU con el botón de la pantalla. */
  function importHu(id = String(IMPORTED_HU.id)): void {
    component.currentHuId = id;
    settle();
    click('Importar');
  }

  /** Importa la HU, genera y deja la previsualización a la vista. */
  function generate(): void {
    importHu();
    click('Generar casos de prueba');
    stream.next(AI_STREAM_DONE);
    stream.complete();
    settle(5000);
  }

  function close(): void {
    fixture.destroy();
    flush();
    discardPeriodicTasks();
  }

  beforeEach(async () => {
    stream = new Subject<StreamEvent>();
    ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', [
      'getActiveProviderName',
      'generateTestCasesSmartStream',
      'refineTestCasesDirectStream',
    ]);
    ai.getActiveProviderName.and.returnValue('DeepSeek (por defecto)');
    ai.generateTestCasesSmartStream.and.callFake(() => stream.asObservable());
    ai.refineTestCasesDirectStream.and.callFake(() => stream.asObservable());
    azure = jasmine.createSpyObj<AzureDevOpsIntegrationService>('AzureDevOpsIntegrationService', ['importUserStory']);
    azure.importUserStory.and.returnValue(of(IMPORTED_HU));
    repos = jasmine.createSpyObj<AzureReposService>('AzureReposService', [
      'getGithubConnection',
      'listProjects',
      'listRepositories',
      'listBranches',
      'getLinkedBranches',
      'getWorkItemChanges',
      'warmAppIndex',
    ]);
    repos.getGithubConnection.and.returnValue(of(null));
    repos.listProjects.and.returnValue(of([{ id: 'org', name: 'org' }]));
    repos.listRepositories.and.returnValue(of([{ id: 'repo-saldo', name: 'saldo-service', defaultBranch: 'develop' }]));
    repos.listBranches.and.returnValue(
      of([
        { name: 'develop', commitId: 'c1' },
        { name: 'feature/x', commitId: 'c2' },
      ]),
    );
    repos.getLinkedBranches.and.returnValue(of([]));
    repos.getWorkItemChanges.and.returnValue(of({ workItemId: IMPORTED_HU.id, groups: [GROUP] }));
    agent = jasmine.createSpyObj<CodeExplorerAgentService>('CodeExplorerAgentService', ['explore']);
    agent.explore.and.returnValue(of(...CODE_AGENT_EVENTS));
    normalizer = jasmine.createSpyObj<CriteriaNormalizerService>('CriteriaNormalizerService', ['normalize', 'doubts']);
    normalizer.normalize.and.resolveTo(NORMALIZED);
    normalizer.doubts.and.returnValue([]);
    scenarios = jasmine.createSpyObj<ScenarioGenerationService>('ScenarioGenerationService', [
      'buildGenerated',
      'buildRefined',
      'repairCoverage',
    ]);
    scenarios.buildGenerated.and.callFake(() => buildGeneratedScenarios());
    huAgent = jasmine.createSpyObj<HuAgentService>('HuAgentService', ['saveTechnicalContext']);
    huAgent.saveTechnicalContext.and.resolveTo();
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);
    cells$ = new BehaviorSubject(['BRAINSTORM', 'PAGOS']);
    spyOn(console, 'error');
    spyOn(console, 'warn');

    await TestBed.configureTestingModule({
      imports: [TestCaseGeneratorComponent],
      providers: [
        provideRouter([]),
        { provide: AiUnifiedService, useValue: ai },
        { provide: AzureDevOpsIntegrationService, useValue: azure },
        { provide: AzureReposService, useValue: repos },
        { provide: CodeExplorerAgentService, useValue: agent },
        { provide: CriteriaNormalizerService, useValue: normalizer },
        { provide: ScenarioGenerationService, useValue: scenarios },
        { provide: HuAgentService, useValue: huAgent },
        { provide: ToastService, useValue: toast },
        { provide: CellsConfigService, useValue: { cells$, getCurrent: () => cells$.value } },
      ],
    }).compileComponents();
  });

  describe('formulario por pasos (solo criterios)', () => {
    it('arranca vacío, con tres pasos y lo que falta para generar', fakeAsync(() => {
      open({ initialSprint: 'Sprint 10', initialCellName: 'PAGOS' });
      expect(text()).toContain('Generar casos de prueba');
      expect(component.flowSteps.map((s) => s.title)).toEqual(['Historia de usuario', 'Criterios', 'Generar matriz']);
      expect(component.generateBlockers.map((b) => b.label)).toEqual([
        'ID de la HU',
        'título',
        'descripción',
        'criterios de aceptación',
      ]);
      expect(text()).toContain('Faltan 4 datos');
      expect(component.cellName).toBe('PAGOS');
      expect(button('Generar casos de prueba').disabled).toBeTrue();
      component.generateInitialHuAndCases();
      settle();
      expect(text()).toContain('Por favor, completa todos los campos requeridos.');
      expect(ai.generateTestCasesSmartStream).not.toHaveBeenCalled();
      close();
    }));

    it('importa la HU desde Azure, reconoce la célula y resume los pasos', fakeAsync(() => {
      open();
      importHu();
      expect(azure.importUserStory).toHaveBeenCalledOnceWith(IMPORTED_HU.id);
      expect(toast.success).toHaveBeenCalledWith('HU 7632264 importada correctamente desde Azure DevOps.');
      expect(events.cells.at(-1)).toBe('BRAINSTORM');
      expect(component.isStepCollapsed('hu')).toBeTrue();
      expect(text()).toContain('7632264 · Consultar saldo de la cuenta · BRAINSTORM · Sprint 249');
      expect(text()).toContain('Listo');
      expect(button('Generar casos de prueba').disabled).toBeFalse();
      click('Editar');
      expect(component.isStepCollapsed('hu')).toBeFalse();
      click('Contraer');
      expect(component.isStepCollapsed('hu')).toBeTrue();
      close();
    }));

    it('valida el ID, avisa si la célula no coincide y explica los errores del PAT', fakeAsync(() => {
      open();
      importHu('abc');
      expect(text()).toContain('Ingresa un ID de HU válido (número entero positivo).');
      expect(azure.importUserStory).not.toHaveBeenCalled();
      azure.importUserStory.and.returnValue(of({ ...IMPORTED_HU, nodeName: 'OTRA' }));
      importHu();
      expect(text()).toContain('No se encontró coincidencia para "OTRA"');
      azure.importUserStory.and.returnValue(throwError(() => ({ error: { message: 'El PAT venció' } })));
      component.toggleStep('hu');
      importHu();
      expect(toast.error).toHaveBeenCalledWith('El PAT venció');
      expect(text()).toContain('Actualizar el PAT en Configuración');
      azure.importUserStory.and.returnValue(throwError(() => null));
      component.importFromAzureDevOps();
      expect(component.azureImportErrorMessage).toContain('No fue posible importar la HU desde Azure DevOps.');
      close();
    }));

    it('si la célula elegida desaparece de la configuración, se limpia', fakeAsync(() => {
      open({ initialCellName: 'PAGOS' });
      cells$.next(['BRAINSTORM']);
      expect(component.cellName).toBe('');
      cells$.next([]);
      expect(component.cellOptions).toEqual(CellsConfigService.DEFAULT_CELLS);
      close();
    }));
  });

  describe('generación', () => {
    it('envía la HU, muestra el avance y al terminar la previsualización', fakeAsync(() => {
      open();
      importHu();
      click('Generar casos de prueba');
      expect(ai.generateTestCasesSmartStream).toHaveBeenCalledOnceWith(
        IMPORTED_HU.description,
        IMPORTED_HU.acceptanceCriteria,
        'Automática',
        '',
        '',
        'criteria',
      );
      expect(component.isAiBusy).toBeTrue();
      expect(component.aiProgressTitle).toBe('Generando con DeepSeek');
      expect(component.aiProgressStep).toBe('Analizando descripción y criterios de aceptación…');
      tick(1800);
      expect(component.aiProgressStep).toBe('Generando escenarios de prueba…');
      stream.next(AI_STREAM_PARTIAL);
      expect(component.streamingReasoning).toBe('Analizando criterios…');
      stream.next(AI_STREAM_DONE);
      stream.complete();
      tick();
      expect(component.aiProgressTitle).toBe('Escenarios identificados');
      settle(5000);
      expect(component.componentState).toBe('previewingGenerated');
      expect(text()).toContain('Previsualización de Casos');
      expect(text()).toContain('Consulta de saldo de cuentas activas y bloqueadas.');
      expect(text()).toContain('Casos de Prueba Generados (2)');
      expect(text()).toContain('7632264_CP2');
      close();
    }));

    it('cancelar corta el stream y vuelve al formulario', fakeAsync(() => {
      open();
      importHu();
      click('Generar casos de prueba');
      component.cancelAiGeneration();
      expect(stream.observed).toBeFalse();
      expect(component.isAiBusy).toBeFalse();
      expect(component.componentState).toBe('initialForm');
      close();
    }));

    it('respuesta incompleta: muestra el error en vez de casos', fakeAsync(() => {
      scenarios.buildGenerated.and.returnValue(null);
      open();
      generate();
      expect(text()).toContain('La respuesta de la IA llegó incompleta o con formato inválido.');
      expect(text()).not.toContain('Guardar HU 7632264_CP1');
      close();
    }));

    it('si el stream falla, explica la causa en el formulario', fakeAsync(() => {
      open();
      importHu();
      click('Generar casos de prueba');
      stream.error({ userMessage: 'La cuenta de DeepSeek no tiene saldo.' });
      settle();
      expect(component.componentState).toBe('initialForm');
      expect(text()).toContain('No se pudieron generar los casos. La cuenta de DeepSeek no tiene saldo.');
      expect(component.isAiBusy).toBeFalse();
      close();
    }));
  });

  describe('previsualización', () => {
    it('"Guardar HU" la entrega al padre sin datos de pantalla y reinicia', fakeAsync(() => {
      open();
      generate();
      component.generatedHUData!.detailedTestCases[1].steps = [];
      component.generatedHUData!.detailedTestCases[1].preconditions = ' ';
      click('Guardar HU');
      const saved = events.saved[0];
      const cases = saved.detailedTestCases ?? [];
      expect(saved.id).toBe('7632264');
      expect(cases.map((tc) => 'isExpanded' in tc)).toEqual([false, false]);
      expect(cases[1].steps).toEqual([{ numero_paso: 1, accion: 'Pasos no definidos.' }]);
      expect(cases[1].preconditions).toBe('N/A');
      expect(saved.generatedTestCaseTitles).toContain('Consultar saldo con cuenta activa');
      settle(200);
      expect(component.componentState).toBe('initialForm');
      expect(component.currentHuId).toBe('');
      expect(component.currentSprint).toBe('Sprint 249');
      close();
    }));

    it('"Confirmar y Añadir al Plan" emite la HU y muestra el envío', fakeAsync(() => {
      open();
      generate();
      click('Confirmar y Añadir al Plan');
      expect(events.generated.length).toBe(1);
      expect(text()).toContain('Enviando al plan de pruebas...');
      settle(600);
      expect(component.generatedHUData).toBeNull();
      close();
    }));

    it('con HUs guardadas se puede confirmar sin generar otra; sin ninguna, avisa', fakeAsync(() => {
      open({ accumulatedHUsCount: 2 });
      expect(text()).toContain('2 HUs guardadas');
      click('Confirmar y añadir al plan');
      expect(events.generated).toEqual([{} as HUData]);
      settle(600);
      fixture.componentRef.setInput('accumulatedHUsCount', 0);
      component.confirmAndEmitHUDataToPlan();
      expect(toast.warning).toHaveBeenCalledWith('No hay HUs para guardar');
      component.saveCurrentHU();
      expect(toast.warning).toHaveBeenCalledWith(
        'No hay datos válidos para guardar. Por favor genera casos de prueba primero',
      );
      close();
    }));

    it('descartar pregunta si se guarda la HU', fakeAsync(() => {
      open();
      generate();
      click('Descartar y volver');
      expect(text()).toContain('¿Deseas guardar la HU "Consultar saldo de la cuenta" antes de cancelar?');
      component.confirmSaveOnCancel();
      settle(200);
      expect([events.saved.length, events.cancelled]).toEqual([1, 1]);
      component.handleCancelGeneration();
      expect(events.cancelled).toBe(2);
      expect(component.isCancelModalOpen).toBeFalse();
      component.discardOnCancel();
      expect(events.saved.length).toBe(1);
      close();
    }));

    it('reiniciar con el formulario a la vista lo vacía sin fallar y conserva célula, sprint y contexto', fakeAsync(() => {
      open();
      component.generateInitialHuAndCases();
      settle();
      expect(component.showFieldError(component.huFormDirective, 'currentHuTitle')).toBeTrue();
      importHu();
      component.resetToInitialForm();
      fixture.detectChanges();
      settle();
      expect(component.showFieldError(component.huFormDirective, 'currentHuTitle')).toBeFalse();
      const field = (name: string) => host().querySelector<HTMLInputElement>(`[name="${name}"]`)?.value;
      expect(['currentHuId', 'currentHuTitle', 'currentDescription', 'currentAcceptanceCriteria'].map(field)).toEqual([
        '',
        '',
        '',
        '',
      ]);
      expect([field('cellName'), field('currentSprint')]).toEqual(['BRAINSTORM', 'Sprint 249']);
      expect([component.cellName, component.currentHuId, component.contextSource]).toEqual([
        'BRAINSTORM',
        '',
        'criteria',
      ]);
      close();
    }));

    it('la exportación avisa cuando no hay casos', fakeAsync(() => {
      open();
      component.exportExecutionMatrixLocal();
      expect(toast.warning).toHaveBeenCalledWith(
        'No hay casos de prueba válidos para exportar o los casos generados indican un error',
      );
      close();
    }));
  });

  describe('refinamiento', () => {
    it('refina con IA los casos actuales y conserva cuáles estaban abiertos', fakeAsync(() => {
      open();
      generate();
      component.startRefinementMode();
      settle();
      expect(text()).toContain('Editando/Refinando Casos');
      component.generatedHUData!.detailedTestCases[0].steps[0].accion = ' ';
      component.generatedHUData!.detailedTestCases[1].isExpanded = true;
      stream = new Subject<StreamEvent>();
      component.handleRefineWithAI({ technique: '', context: 'más negativos' });
      const [, sent, technique, context] = ai.refineTestCasesDirectStream.calls.mostRecent().args;
      expect(sent[0].steps[0].accion).toBe('Acción no definida por el usuario.');
      expect([technique, context]).toEqual(['Automática', 'más negativos']);
      expect(component.aiProgressTitle).toBe('Refinando con DeepSeek');
      const [first, second] = buildDetailedTestCases();
      scenarios.buildRefined.and.returnValue([first, { ...first, title: 'Nuevo' }, second]);
      stream.next(AI_STREAM_DONE);
      stream.complete();
      settle();
      expect(component.generatedHUData!.detailedTestCases.map((tc) => tc.isExpanded)).toEqual([true, false, true]);
      component.cancelRefinementEditing();
      settle();
      expect(text()).toContain('Casos de Prueba Generados (3)');
      close();
    }));

    it('si el refinamiento falla conserva los casos', fakeAsync(() => {
      open();
      component.refineHuCasesWithAI();
      expect(component.formError).toBe('No hay datos generados para refinar.');
      generate();
      stream = new Subject<StreamEvent>();
      component.refineHuCasesWithAI();
      stream.error({ userMessage: 'La cuenta de DeepSeek no tiene saldo.' });
      expect(component.formError).toContain('No se pudieron refinar los casos.');
      expect(component.generatedHUData!.detailedTestCases.length).toBe(2);
      close();
    }));

    it('los pasos se agregan, eliminan y reordenan con numeración continua', fakeAsync(() => {
      open();
      generate();
      const testCase = component.generatedHUData!.detailedTestCases[0];
      const actions = () => testCase.steps.map((s) => `${s.numero_paso} ${s.accion}`);
      component.addTestCaseStep(testCase);
      testCase.steps[2].accion = 'Confirmar';
      const drop = new DragEvent('drop');
      component.onTestCaseStepDragStart(drop, testCase.steps[2], testCase);
      component.onTestCaseStepDrop(drop, testCase.steps[0], testCase);
      expect(actions()).toEqual(['1 Confirmar', '2 Ingresar a la consulta de saldo', '3 Seleccionar la cuenta']);
      component.deleteTestCaseStep(testCase, 1);
      expect(actions()).toEqual(['1 Confirmar', '2 Seleccionar la cuenta']);
      close();
    }));
  });

  describe('criterios + código', () => {
    beforeEach(() => repos.getGithubConnection.and.returnValue(of(GITHUB_OK)));

    it('con GitHub conectado agrega los pasos de código y explora solo la HU importada', fakeAsync(() => {
      open();
      expect(component.contextSource).toBe('criteria-code');
      expect(component.flowSteps.map((s) => s.id)).toEqual(['hu', 'criteria', 'code', 'context', 'generate']);
      importHu();
      expect(normalizer.normalize).toHaveBeenCalledOnceWith(IMPORTED_HU.description, IMPORTED_HU.acceptanceCriteria);
      expect(component.flowStep('code').summary).toBe('1 repo(s) · 1 archivos');
      expect(text()).toContain('saldo-service');
      expect(text()).toContain('PR 12');
      settle(900);
      const input = agent.explore.calls.mostRecent().args[0];
      expect(input).toEqual(
        jasmine.objectContaining({
          workItemId: 7632264,
          excludedGroups: [],
          target: null,
          mode: 'criteria-code',
          acceptanceCriteria: NORMALIZED,
        }),
      );
      expect(huAgent.saveTechnicalContext.calls.mostRecent().args[0]).toBe('7632264');
      expect(component.flowStep('context').summary).toBe('3 criterios evaluados');
      expect(component.generateSummary).toBe('3 criterios · 1 repo(s) · 1 archivos · contexto técnico listo');
      close();
    }));

    it('la tabla de cobertura se filtra y corregir un estado cambia lo que se envía', fakeAsync(() => {
      open();
      importHu();
      settle(900);
      expect(text()).toContain('Cobertura de criterios en el código');
      expect(component.codeCoverageSummary.map((s) => `${s.label} ${s.count}`)).toEqual([
        'Implementados 1',
        'Parciales 1',
        'Sin evidencia 1',
      ]);
      click('Parciales: 1');
      expect(component.visibleCoverageRows.map((r) => r.id)).toEqual(['CA-02']);
      click('Ver todos');
      component.setCoverageStatus('CA-03', 'DIFERENTE');
      click('Generar casos de prueba');
      const args = ai.generateTestCasesSmartStream.calls.mostRecent().args;
      expect(args[1]).toBe(NORMALIZED);
      expect(args[4]).toBe(CODE_CONTEXT_WITH_COVERAGE.replace('SIN EVIDENCIA', 'DIFERENTE'));
      expect(args[5]).toBe('criteria-code');
      close();
    }));

    it('generar sin contexto explora primero y continúa solo', fakeAsync(() => {
      open();
      importHu();
      expect(component.generateButtonLabel).toBe('Explorar código y generar casos');
      click('Explorar código y generar casos');
      expect(agent.explore).toHaveBeenCalledTimes(1);
      expect(ai.generateTestCasesSmartStream).toHaveBeenCalledTimes(1);
      close();
    }));

    it('pide los escenarios que faltan cuando un CA queda sin cubrir', fakeAsync(() => {
      const [first, second] = buildDetailedTestCases();
      scenarios.buildGenerated.and.returnValue(buildGeneratedScenarios({ cases: [first], coverageGap: ['CA-02'] }));
      scenarios.repairCoverage.and.resolveTo(
        buildGeneratedScenarios({ cases: [first, second], coverageGap: ['CA-03'] }),
      );
      open();
      importHu();
      settle(900);
      click('Generar casos de prueba');
      stream.next(AI_STREAM_DONE);
      stream.complete();
      settle(5000);
      expect(scenarios.repairCoverage.calls.mostRecent().args[2]).toEqual(['CA-02']);
      expect(text()).toContain('Casos de Prueba Generados (2)');
      expect(text()).toContain('1 criterio sin escenario: CA-03. Revísalo antes de añadir la HU al plan.');
      close();
    }));

    it('cambiar criterios o repositorios marca o descarta el contexto y lo explica', fakeAsync(() => {
      open();
      importHu();
      settle(900);
      component.currentDescription += ' Cambio.';
      settle();
      expect(component.flowStep('context').status).toBe('stale');
      expect(text()).toContain('Los criterios o la descripción cambiaron después de explorar.');
      component.toggleChangeGroup(GROUP);
      settle();
      expect(component.codeContextText).toBe('');
      expect(text()).toContain('Se descartó el contexto técnico porque cambiaste los repositorios a analizar.');
      expect(component.isCodeTargetReady).toBeFalse();
      close();
    }));

    it('sin PRs preselecciona la rama con el ID de la HU y la analiza', fakeAsync(() => {
      repos.getWorkItemChanges.and.returnValue(of({ workItemId: IMPORTED_HU.id, groups: [] }));
      repos.getLinkedBranches.and.returnValue(
        of([{ projectId: 'org', repositoryId: 'repo-saldo', branch: 'feature/x' }]),
      );
      open();
      importHu();
      expect(component.codeLinkedBranchHint).toBe('Rama con el ID de la HU en GitHub preseleccionada: "feature/x".');
      settle(900);
      expect(agent.explore.calls.mostRecent().args[0].target).toEqual(
        jasmine.objectContaining({ repositoryName: 'saldo-service', branch: 'feature/x', baseBranch: 'develop' }),
      );
      close();
    }));

    it('la exploración se puede cancelar y su error se muestra', fakeAsync(() => {
      agent.explore.and.returnValue(NEVER);
      open();
      importHu();
      settle(900);
      expect(component.generateButtonLabel).toBe('Explorando código…');
      click('Cancelar exploración');
      expect(component.codeExploring).toBeFalse();
      expect(component.codeAgentLog).toEqual(['Exploración cancelada.']);
      agent.explore.and.returnValue(throwError(() => ({ error: { message: 'GitHub no responde' } })));
      component.exploreCode();
      settle();
      expect(toast.error).toHaveBeenCalledWith('GitHub no responde');
      expect(button('Reintentar exploración').disabled).toBeFalse();
      close();
    }));

    it('el límite de GitHub se avisa sin decir que la HU no tiene código', fakeAsync(() => {
      repos.getWorkItemChanges.and.returnValue(throwError(() => ({ status: 429, error: { message: 'Límite' } })));
      open();
      importHu();
      expect(text()).toContain('Límite');
      expect(repos.getLinkedBranches).not.toHaveBeenCalled();
      close();
    }));
  });
});
