import { ElementRef } from '@angular/core';
import { TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { IMPORTED_HU } from '../../../../../testing/fixtures/hu.fixture';
import { GITHUB_OK, GROUP, GeneratorFakes } from '../../testing/generator-fakes';
import { BranchPickerStore } from './branch-picker.store';
import { CodeExplorerStore } from './code-explorer.store';
import { CodeTargetStore } from './code-target.store';
import { CriteriaStore } from './criteria.store';
import { ExtraBranchesStore } from './extra-branches.store';
import { GeneratorDom } from './generator-dom';
import { HuChangesStore } from './hu-changes.store';
import { HuFormStore } from './hu-form.store';
import { StepPanelsStore } from './step-panels.store';
import { TechContextStore } from './tech-context.store';

describe('Generador · código a analizar', () => {
  let fakes: GeneratorFakes;
  let form: HuFormStore;
  let picker: BranchPickerStore;
  let extras: ExtraBranchesStore;
  let target: CodeTargetStore;
  let context: TechContextStore;
  let explorer: CodeExplorerStore;

  beforeEach(() => {
    fakes = new GeneratorFakes();
    TestBed.configureTestingModule({
      providers: [
        fakes.providers,
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        [GeneratorDom, HuFormStore, StepPanelsStore, CriteriaStore, TechContextStore, BranchPickerStore],
        [HuChangesStore, ExtraBranchesStore, CodeTargetStore, CodeExplorerStore],
      ],
    });
    form = TestBed.inject(HuFormStore);
    picker = TestBed.inject(BranchPickerStore);
    extras = TestBed.inject(ExtraBranchesStore);
    target = TestBed.inject(CodeTargetStore);
    context = TestBed.inject(TechContextStore);
    explorer = TestBed.inject(CodeExplorerStore);
    spyOn(console, 'warn');
  });

  /** Elige la rama con los selectores. */
  function pick(branch: string): void {
    if (!picker.project()) void picker.chooseProject('org');
    else void picker.chooseRepository('repo-saldo');
    flushMicrotasks();
    picker.chooseBranch(branch);
  }

  function settle(ms = 0): void {
    TestBed.tick();
    tick(ms);
    TestBed.tick();
  }

  describe('ramas agregadas a mano', () => {
    it('la base es la principal del repositorio, la que usa la HU allí o la que elija el usuario', fakeAsync(() => {
      pick('feature/x');
      expect([extras.base(), extras.canAdd(), extras.isBaseSuggested()]).toEqual(['develop', true, true]);
      form.huId.set('7');
      fakes.repos.getWorkItemChanges.and.returnValue(
        of({ workItemId: 7, groups: [{ ...GROUP, targetBranch: 'current' }] }),
      );
      TestBed.inject(HuChangesStore).load(7);
      expect(extras.base()).toBe('current');
      extras.chosenBase.set('feature/y');
      expect([extras.base(), extras.isBaseSuggested()]).toEqual(['feature/y', false]);
      void picker.chooseRepository('repo-saldo');
      flushMicrotasks();
    }));

    it('no permite agregar la rama principal ni repetir una; al agregar deja los selectores libres', fakeAsync(() => {
      pick('develop');
      expect(extras.problem()).toContain('distinta de la principal (develop)');
      expect(extras.canAdd()).toBeFalse();
      picker.chooseBranch('feature/x');
      extras.add();
      expect(extras.targets()).toEqual([
        {
          project: 'org',
          repositoryId: 'repo-saldo',
          repositoryName: 'saldo-service',
          branch: 'feature/x',
          baseBranch: 'develop',
        },
      ]);
      expect([picker.repositoryId(), picker.branch(), target.isReady()]).toEqual(['', '', true]);
      pick('feature/x');
      expect(extras.problem()).toContain('ya está agregada');
      picker.chooseBranch('feature/y');
      extras.add();
      extras.remove(extras.targets()[0]);
      expect(extras.targets().map(({ branch }) => branch)).toEqual(['feature/y']);
    }));

    it('una rama elegida sin agregar también se analiza', fakeAsync(() => {
      form.huId.set('7');
      pick('feature/x');
      expect(extras.pending()?.branch).toBe('feature/x');
      expect(target.scope()).toEqual({
        target: jasmine.objectContaining({ branch: 'feature/x', baseBranch: 'develop', commitId: 'c-feature/x' }),
      });
      extras.add();
      pick('feature/y');
      expect(target.scope()).toEqual({
        workItemId: 7,
        excludedGroups: undefined,
        extraTargets: extras.all(),
        ignoreWorkItemGroups: true,
        target: null,
      });
      expect(extras.all().map(({ branch }) => branch)).toEqual(['feature/x', 'feature/y']);
    }));
  });

  describe('búsqueda en GitHub', () => {
    it('avisa si falta la conexión y no cambia el modo que eligió el usuario', () => {
      expect(target.isGithubMissing()).toBeFalse();
      target.connect();
      expect(fakes.repos.provider).toBe('github');
      expect(target.isGithubMissing()).toBeTrue();
      expect(form.source()).toBe('criteria');
      fakes.repos.getGithubConnection.and.returnValue(of(GITHUB_OK));
      target.chooseSource('criteria');
      target.connect();
      expect([target.isGithubMissing(), form.source()]).toEqual([false, 'criteria']);
    });

    it('si el ID cambia mientras se busca, no queda cargando ni muestra los cambios de la otra HU', () => {
      const answer = new Subject<{ workItemId: number; groups: (typeof GROUP)[] }>();
      fakes.repos.getWorkItemChanges.and.returnValue(answer);
      const changes = TestBed.inject(HuChangesStore);
      form.huId.set('7');
      changes.load(7);
      form.huId.set('8');
      answer.next({ workItemId: 7, groups: [GROUP] });
      answer.complete();
      expect([changes.isLoading(), changes.isShown()]).toEqual([false, false]);
    });

    it('"Reintentar" repite la consulta que falló', fakeAsync(() => {
      fakes.repos.listRepositories.and.returnValues(
        throwError(() => new Error('Sin conexión')),
        of([{ id: 'repo-saldo', name: 'saldo-service', defaultBranch: 'develop' }]),
      );
      void picker.loadProjects();
      flushMicrotasks();
      expect(picker.error()).toBe('Sin conexión');
      target.retry();
      flushMicrotasks();
      expect([picker.error(), picker.branch()]).toEqual([null, 'develop']);
    }));
  });

  describe('exploración automática', () => {
    beforeEach(() => {
      form.source.set('criteria-code');
      form.description.set('Como usuario quiero…');
      form.huId.set('7743787');
    });

    it('explora una sola vez y vuelve a hacerlo si cambia el código a analizar', fakeAsync(() => {
      fakes.agent.explore.and.returnValue(of());
      pick('feature/x');
      settle(900);
      expect(fakes.agent.explore).toHaveBeenCalledTimes(1);
      settle(900);
      expect(fakes.agent.explore).toHaveBeenCalledTimes(1);
      picker.chooseBranch('feature/y');
      settle(900);
      expect(fakes.agent.explore).toHaveBeenCalledTimes(2);
      settle();
    }));

    it('si el código cambia mientras explora, corta y empieza con la nueva selección', fakeAsync(() => {
      fakes.agent.explore.and.returnValue(NEVER);
      pick('feature/x');
      settle(900);
      expect(explorer.isExploring()).toBeTrue();
      picker.chooseBranch('feature/y');
      settle();
      expect(explorer.isExploring()).toBeFalse();
      settle(900);
      expect(fakes.agent.explore.calls.mostRecent().args[0].target?.branch).toBe('feature/y');
      explorer.cancel();
      settle();
    }));

    it('no explora si ya hay contexto, en "Solo criterios" o sin la HU', fakeAsync(() => {
      context.text.set('contexto');
      picker.repositories.set([]);
      pick('feature/x');
      context.text.set('contexto');
      settle(900);
      context.text.set('');
      form.source.set('criteria');
      picker.chooseBranch('feature/y');
      settle(900);
      form.source.set('criteria-code');
      form.huId.set('');
      picker.chooseBranch('feature/x');
      settle(900);
      expect(fakes.agent.explore).not.toHaveBeenCalled();
    }));

    it('baja el código mientras se interpretan los criterios y evalúa la lista ya numerada, una sola vez', fakeAsync(() => {
      let finish!: (text: string) => void;
      fakes.normalizer.normalize.and.returnValue(new Promise<string>((done) => (finish = done)));
      form.acceptanceCriteria.set('El sistema debe validar el archivo');
      pick('feature/x');
      void TestBed.inject(CriteriaStore).normalize();
      void explorer.explore();
      settle(900);
      expect(fakes.agent.explore).toHaveBeenCalledTimes(1);
      let criteria: string | undefined;
      void fakes.agent.explore.calls.mostRecent().args[0].numberedCriteria?.then((text) => (criteria = text));
      settle();
      expect(criteria).toBeUndefined();
      finish('- [CA-01] Validar el archivo');
      settle();
      expect(criteria).toBe('- [CA-01] Validar el archivo');
      expect(fakes.normalizer.normalize).toHaveBeenCalledTimes(1);
      expect(fakes.agent.explore).toHaveBeenCalledTimes(1);
    }));

    it('le pasa al agente los cambios de la HU recién consultados; viejos o incompletos los pide de nuevo', fakeAsync(() => {
      const changes = TestBed.inject(HuChangesStore);
      form.huId.set(String(IMPORTED_HU.id));
      changes.load(Number(IMPORTED_HU.id));
      settle();
      expect(changes.fresh()?.groups).toEqual([GROUP]);
      tick(3 * 60_000);
      expect(changes.fresh()).toBeUndefined();
      fakes.repos.getWorkItemChanges.and.returnValue(
        of({ workItemId: Number(IMPORTED_HU.id), groups: [GROUP], limitedUntil: '2026-01-01T00:00:00Z' }),
      );
      changes.load(Number(IMPORTED_HU.id));
      settle();
      expect(changes.fresh()).toBeUndefined();
      settle(900);
    }));
  });
});
