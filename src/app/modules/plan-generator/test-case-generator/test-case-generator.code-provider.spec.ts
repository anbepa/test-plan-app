import { ChangeDetectorRef, ElementRef } from '@angular/core';
import { of, throwError } from 'rxjs';
import { TestCaseGeneratorComponent } from './test-case-generator.component';
import { createTestCaseGenerator } from '../testing/create-test-case-generator';

describe('TestCaseGeneratorComponent · código de la HU desde GitHub', () => {
  const cdrStub = { markForCheck: () => {}, detach: () => {}, detectChanges: () => {} } as unknown as ChangeDetectorRef;
  const elementRefStub = { nativeElement: document.createElement('div') } as ElementRef;
  const zoneStub = { run: (fn: () => unknown) => fn(), runOutsideAngular: (fn: () => unknown) => fn() } as any;

  function createComponent(repos: any) {
    return createTestCaseGenerator({
      cdr: cdrStub,
      elementRef: elementRefStub,
      cellsConfig: { cells$: { subscribe: () => ({ unsubscribe: () => {} }) }, getCurrent: () => [] },
      azureRepos: repos,
      ngZone: zoneStub,
    });
  }

  it('consulta siempre GitHub y no avisa si la conexión existe', () => {
    const repos = {
      provider: 'azure',
      getGithubConnection: () => of({ owner: 'cib-bancolombia', status: 'connected' }),
      listProjects: () => of([{ id: 'cib-bancolombia', name: 'cib-bancolombia' }]),
      listRepositories: () => of([]),
    } as any;
    const component = createComponent(repos);
    (component as any).loadCodeProvider();
    expect(repos.provider).toBe('github');
    expect(component.codeProjectLabel).toBe('Organización');
    expect(component.githubCodeMissing).toBeFalse();
    // Con GitHub configurado, "Criterios + código" queda por defecto.
    expect(component.contextSource).toBe('criteria-code');
  });

  it('no cambia el modo si el usuario ya eligió "Solo criterios"', () => {
    const repos = {
      provider: 'github',
      getGithubConnection: () => of({ owner: 'cib-bancolombia', status: 'connected' }),
      listProjects: () => of([]),
    } as any;
    const component = createComponent(repos);
    component.onContextSourceChange('criteria');
    (component as any).loadCodeProvider();
    expect(component.contextSource).toBe('criteria');
  });

  it('avisa que falta configurar GitHub cuando no hay conexión', () => {
    const component = createComponent({ provider: 'github', getGithubConnection: () => of(null) } as any);
    (component as any).loadCodeProvider();
    expect(component.githubCodeMissing).toBeTrue();
  });

  it('avisa también si la consulta de la conexión falla', () => {
    const component = createComponent({
      provider: 'github',
      getGithubConnection: () => throwError(() => new Error('500')),
    } as any);
    (component as any).loadCodeProvider();
    expect(component.githubCodeMissing).toBeTrue();
  });
  describe('exploración automática del contexto técnico', () => {
    beforeEach(() => jasmine.clock().install());
    afterEach(() => jasmine.clock().uninstall());

    function ready(component: TestCaseGeneratorComponent) {
      spyOnProperty(component, 'usesCodeContext').and.returnValue(true);
      spyOnProperty(component, 'isCodeTargetReady').and.returnValue(true);
      component.currentDescription = 'Como usuario quiero…';
      component.currentHuId = '7743787';
      return spyOn(component, 'exploreCode');
    }

    it('explora sola una vez cuando la HU y su código están listos (sin generar)', () => {
      const component = createComponent({} as any);
      const explore = ready(component);
      component.scheduleAutoExplore();
      component.scheduleAutoExplore();
      jasmine.clock().tick(900);
      expect(explore).toHaveBeenCalledTimes(1);
      // No se repite (p. ej. tras cancelar o fallar) hasta que cambie la HU o el código.
      component.scheduleAutoExplore();
      jasmine.clock().tick(900);
      expect(explore).toHaveBeenCalledTimes(1);
      component.clearCodeContext('cambiaste la rama');
      jasmine.clock().tick(900);
      expect(explore).toHaveBeenCalledTimes(2);
    });

    it('no explora si ya hay contexto o si el modo es "Solo criterios"', () => {
      const component = createComponent({} as any);
      const explore = ready(component);
      component.codeContextText = 'contexto';
      component.scheduleAutoExplore();
      jasmine.clock().tick(900);
      expect(explore).not.toHaveBeenCalled();
    });
  });

  it('si los criterios aún se están interpretando, espera a que terminen y explora una sola vez', async () => {
    let finish!: (text: string) => void;
    const normalize = jasmine.createSpy('normalize').and.returnValue(new Promise<string>((done) => (finish = done)));
    const explore = jasmine.createSpy('explore').and.returnValue(of());
    const component = createTestCaseGenerator({
      cdr: cdrStub,
      elementRef: elementRefStub,
      codeAgent: { explore },
      criteriaNormalizer: { normalize, doubts: () => [] },
      ngZone: zoneStub,
    });
    component.contextSource = 'criteria-code';
    spyOnProperty(component, 'isCodeTargetReady').and.returnValue(true);
    component.currentDescription = 'Como usuario quiero…';
    component.currentAcceptanceCriteria = 'El sistema debe validar el archivo';
    // Tope: si vuelve el ciclo sin fin, la prueba falla en vez de congelar el navegador.
    const refresh = component.refreshNormalizedCriteria.bind(component);
    const calls = spyOn(component, 'refreshNormalizedCriteria').and.callFake(() =>
      calls.calls.count() > 20 ? new Promise<void>(() => {}) : refresh(),
    );

    void component.refreshNormalizedCriteria();
    component.exploreCode();
    await new Promise((resolve) => setTimeout(resolve));
    expect(calls).toHaveBeenCalledTimes(2);
    expect(explore).not.toHaveBeenCalled();

    finish('- [CA-01] Validar el archivo');
    await new Promise((resolve) => setTimeout(resolve));
    expect(normalize).toHaveBeenCalledTimes(1);
    expect(explore).toHaveBeenCalledTimes(1);
    expect(explore.calls.mostRecent().args[0].acceptanceCriteria).toBe('- [CA-01] Validar el archivo');
  });
});
