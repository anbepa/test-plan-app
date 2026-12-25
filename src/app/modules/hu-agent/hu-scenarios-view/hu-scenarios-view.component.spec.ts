import { By } from '@angular/platform-browser';
import { Component, input } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { UserStoryRecord } from '@domain/models/user-story/gateway/user-story.gateway';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { HuSyncService } from '@domain/usecases/settings-sync/hu-sync.service';
import { ToastService } from '@core/services/toast.service';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import { HUData } from '@domain/models/hu-data.model';
import { HuAgentChatComponent } from './hu-agent-chat/hu-agent-chat.component';
import { HuScenariosViewComponent } from './hu-scenarios-view.component';
import { FakePorts, createFakePorts, provideFakePorts } from '../../../../testing/fake-ports';
import { buildDetailedTestCases, buildHuData } from '../../../../testing/fixtures/hu.fixture';
import { buildDbUserStory } from '../../../../testing/fixtures/test-plan.fixture';

@Component({ selector: 'app-hu-agent-chat', template: 'chat de la HU' })
class ChatStubComponent {
  hu = input<unknown>();
  applyScenarios = input<unknown>();
}

@Component({ selector: 'app-excel-matrix-exporter', template: '' })
class ExcelStubComponent {
  generateMatrixExcel = jasmine.createSpy('generateMatrixExcel');
}

const UUID = 'us-uuid-1';
const event = () => new MouseEvent('click');

describe('HuScenariosViewComponent (caracterización)', () => {
  let fixture: ComponentFixture<HuScenariosViewComponent>;
  let component: HuScenariosViewComponent;
  let ports: FakePorts;
  let db: jasmine.SpyObj<DatabaseService>;
  let toast: jasmine.SpyObj<ToastService>;
  let exporter: jasmine.SpyObj<ExportService>;
  let ai: jasmine.SpyObj<AiUnifiedService>;
  let sync: HuSyncService;
  let router: Router;
  let navigate: jasmine.Spy;
  let query: Record<string, string>;

  const text = (): string => ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  const cases = () => component.scenarios.cases();
  const titles = () => cases().map((tc) => tc.title);

  function button(label: string): HTMLButtonElement {
    const found = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find((b) =>
      b.textContent?.trim().includes(label),
    );
    if (!found) throw new Error(`No hay botón "${label}"`);
    return found;
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function open(hu: HUData | null = buildHuData({ dbUuid: UUID })): Promise<void> {
    spyOn(router, 'getCurrentNavigation').and.returnValue({
      extras: { state: hu ? { hu, testPlanId: 'plan-1', testPlanTitle: 'Plan de pagos' } : {} },
    } as unknown as ReturnType<Router['getCurrentNavigation']>);
    fixture = TestBed.createComponent(HuScenariosViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await settle();
  }

  afterEach(() => localStorage.removeItem('hu_sync_cache'));

  beforeEach(async () => {
    // HuSyncService guarda la última HU en el navegador: sin esto se filtra de una prueba a otra.
    localStorage.removeItem('hu_sync_cache');
    spyOn(console, 'error');
    query = {};
    ports = createFakePorts();
    db = jasmine.createSpyObj<DatabaseService>('DatabaseService', [
      'getUserStoryWithTestCases',
      'getTestPlanHeaderById',
      'saveSingleTestCase',
      'saveHuScenariosTransactional',
      'updateUserStoryRefinement',
    ]);
    db.getUserStoryWithTestCases.and.resolveTo(buildDbUserStory());
    db.saveHuScenariosTransactional.and.resolveTo();
    db.updateUserStoryRefinement.and.resolveTo();
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);
    exporter = jasmine.createSpyObj<ExportService>('ExportService', ['exportToDOCX', 'exportScenariosToPDF']);
    exporter.exportScenariosToPDF.and.resolveTo();
    ai = jasmine.createSpyObj<AiUnifiedService>('AiUnifiedService', ['refineTestCasesDirectStream']);
    await TestBed.configureTestingModule({
      imports: [HuScenariosViewComponent],
      providers: [
        provideRouter([]),
        ...provideFakePorts(ports),
        { provide: DatabaseService, useValue: db },
        { provide: ToastService, useValue: toast },
        { provide: ExportService, useValue: exporter },
        { provide: AiUnifiedService, useValue: ai },
        {
          provide: ActivatedRoute,
          useFactory: () => ({ snapshot: { queryParamMap: convertToParamMap(query) } }),
        },
      ],
    })
      .overrideComponent(HuScenariosViewComponent, {
        remove: { imports: [HuAgentChatComponent, ExcelMatrixExporterComponent] },
        add: { imports: [ChatStubComponent, ExcelStubComponent] },
      })
      .compileComponents();
    router = TestBed.inject(Router);
    navigate = spyOn(router, 'navigate').and.resolveTo(true);
    sync = TestBed.inject(HuSyncService);
    spyOn(sync, 'publishHuUpdate').and.callThrough();
  });

  describe('carga', () => {
    it('muestra los escenarios que envía la pantalla anterior sin volver a consultarlos', async () => {
      await open();
      expect(text()).toContain('HU: 7632264 - Consultar saldo de la cuenta');
      expect(text()).toContain('Casos de Prueba (2)');
      expect(text()).toContain('7632264_CP1');
      expect(text()).toContain('chat de la HU');
      expect(ports.userStories.findWithTestCases).not.toHaveBeenCalled();
    });

    it('sin escenarios en la navegación los trae ordenados de la base de datos', async () => {
      ports.userStories.findWithTestCases.and.resolveTo(buildDbUserStory() as UserStoryRecord);
      await open(buildHuData({ dbUuid: UUID, detailedTestCases: [] }));
      expect(ports.userStories.findWithTestCases).toHaveBeenCalledOnceWith({ id: UUID });
      expect(cases()[0].steps.map((s) => s.accion)).toEqual(['Ingresar al módulo de pagos', 'Confirmar pago']);
    });

    it('sin UUID busca por plan e id de la HU y guarda el UUID encontrado', async () => {
      ports.userStories.findWithTestCases.and.resolveTo(buildDbUserStory() as UserStoryRecord);
      await open(buildHuData({ detailedTestCases: [] }));
      expect(ports.userStories.findWithTestCases).toHaveBeenCalledOnceWith({
        testPlanId: 'plan-1',
        customId: '7632264',
      });
      expect(component.scenarios.hu()!.dbUuid).toBe(UUID);
    });

    it('HU sin casos: muestra el estado vacío', async () => {
      await open(buildHuData({ dbUuid: UUID, detailedTestCases: [] }));
      expect(text()).toContain('Esta HU no tiene casos de prueba.');
      expect(button('Exportar Matriz').disabled).toBeTrue();
    });

    it('al recargar la página recupera la HU por la URL', async () => {
      query = { huId: UUID, testPlanId: 'plan-9' };
      db.getTestPlanHeaderById.and.resolveTo({ id: 'plan-9', title: 'Plan 9' });
      await open(null);
      expect(db.getUserStoryWithTestCases).toHaveBeenCalledOnceWith(UUID);
      expect(component.scenarios.testPlanTitle()).toBe('Plan 9');
      expect(text()).toContain('HU: HU-1 - Pagar factura');
    });

    it('si la HU no existe o falla la consulta avisa y vuelve al plan', async () => {
      query = { huId: UUID, testPlanId: 'plan-9' };
      db.getUserStoryWithTestCases.and.resolveTo(null);
      await open(null);
      expect(toast.warning).toHaveBeenCalledWith('No se encontró la HU en la base de datos');
      expect(navigate).toHaveBeenCalledWith(['/viewer'], { queryParams: { id: 'plan-9' } });
      db.getUserStoryWithTestCases.and.rejectWith(new Error('x'));
      component.ngOnInit();
      await settle();
      expect(toast.error).toHaveBeenCalledWith('Error al recuperar la HU desde la base de datos');
    });

    it('sin datos avisa y ofrece regresar', async () => {
      await open(null);
      expect(toast.warning).toHaveBeenCalledWith('No se encontró la HU seleccionada');
      button('Regresar').click();
      expect(navigate).toHaveBeenCalledWith(['/viewer']);
    });

    it('recibe los cambios que publica otra pantalla', async () => {
      await open();
      sync.publishHuUpdate(buildHuData({ dbUuid: UUID, title: 'Título nuevo' }), 'plan-1', 'viewer');
      fixture.detectChanges();
      expect(text()).toContain('Título nuevo');
    });
  });

  it('la búsqueda filtra sin cambiar el número de caso', async () => {
    await open();
    component.search.set('BLOQUEADA');
    fixture.detectChanges();
    const rows = (fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('7632264_CP2');
  });

  it('las migas llevan a la lista y al plan', async () => {
    await open();
    button('Lista de Planes').click();
    expect(navigate).toHaveBeenCalledWith(['/viewer']);
    button('Detalle del Plan').click();
    expect(navigate).toHaveBeenCalledWith(['/viewer'], { queryParams: { id: 'plan-1' } });
  });

  it('el menú de exportar se cierra con un clic afuera o con Escape', async () => {
    await open();
    for (const close of [
      () => document.body.click(),
      () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
    ]) {
      component.toggleExportMenu(event());
      expect(component.exportMenuOpen()).toBeTrue();
      close();
      expect(component.exportMenuOpen()).toBeFalse();
    }
  });

  it('exporta solo la HU en Word, Excel y PDF', async () => {
    await open();
    component.toggleExportMenu(event());
    await component.exportMatrix('docx');
    expect(component.exportMenuOpen()).toBeFalse();
    expect(exporter.exportToDOCX).toHaveBeenCalledOnceWith(component.scenarios.hu()!);
    await component.exportMatrix('xlsx');
    const excel = fixture.debugElement.query(By.directive(ExcelStubComponent)).componentInstance as ExcelStubComponent;
    expect(excel.generateMatrixExcel).toHaveBeenCalledOnceWith(component.scenarios.hu()!);
    await component.exportMatrix('pdf');
    expect(exporter.exportScenariosToPDF).toHaveBeenCalledOnceWith(component.scenarios.hu()!, 'Plan de pagos');
    expect(toast.success).toHaveBeenCalledWith('Escenarios PDF descargados exitosamente');
    exporter.exportScenariosToPDF.and.rejectWith(new Error('sin fuente'));
    await component.exportMatrix('pdf');
    expect(toast.error).toHaveBeenCalledWith('sin fuente');
  });

  describe('edición manual', () => {
    beforeEach(async () => {
      await open();
      button('Editar Matriz').click();
      fixture.detectChanges();
    });

    it('guarda solo el caso editado, sin pasos vacíos, y avisa al resto de la app', async () => {
      db.saveSingleTestCase.and.callFake(async (_id, tc) => ({ ...tc, dbId: 'tc-9' }));
      component.editing.edit(0);
      component.editing.patch({ title: 'Nuevo título' });
      component.editing.addStep();
      expect(titles()[0]).not.toBe('Nuevo título');
      await component.editing.save();
      expect(db.saveSingleTestCase).toHaveBeenCalledOnceWith(UUID, jasmine.objectContaining({ title: 'Nuevo título' }));
      expect(cases()[0].dbId).toBe('tc-9');
      expect(cases()[0].steps.map((s) => s.numero_paso)).toEqual([1, 2]);
      expect(toast.success).toHaveBeenCalledWith('Escenario guardado correctamente');
      expect(sync.publishHuUpdate).toHaveBeenCalledWith(component.scenarios.hu()!, 'plan-1', 'viewer');
      expect(component.editing.draft()).toBeNull();
    });

    it('cancelar restaura el caso original', () => {
      component.editing.edit(0);
      component.editing.patch({ title: 'X' });
      component.editing.setStep(0, 'X');
      component.editing.cancel();
      expect(component.editing.rows()[0].tc).toEqual(buildDetailedTestCases()[0]);
    });

    it('un caso nuevo se edita arriba y al guardar queda de último', async () => {
      db.saveSingleTestCase.and.callFake(async (_id, tc) => tc);
      component.selection.toggle(0, true);
      button('+ Agregar Caso').click();
      expect(component.editing.rows().map((row) => row.tc.title)).toEqual(['', ...titles()]);
      component.editing.patch({ title: 'Caso nuevo' });
      await component.editing.save();
      expect(titles()[2]).toBe('Caso nuevo');
      expect(component.selection.selected()).toEqual([0]);
    });

    it('un caso nuevo vacío se descarta; uno sin título no se guarda', async () => {
      component.editing.addCase();
      await component.editing.save();
      expect(component.editing.draft()).toBeNull();
      expect(cases().length).toBe(2);
      expect(toast.warning).toHaveBeenCalledWith(jasmine.stringContaining('escenario vacío'));
      component.editing.edit(0);
      component.editing.patch({ title: '' });
      await component.editing.save();
      expect(toast.warning).toHaveBeenCalledWith('El escenario debe tener un título para poder guardarse.');
      expect(db.saveSingleTestCase).not.toHaveBeenCalled();
      expect(component.editing.rows()[0].editing).toBeTrue();
    });

    it('si guardar falla o no hay UUID avisa', async () => {
      db.saveSingleTestCase.and.rejectWith(new Error('x'));
      component.editing.edit(0);
      await component.editing.save();
      expect(toast.error).toHaveBeenCalledWith('Error al guardar el escenario');
      component.scenarios.hu.update((hu) => ({ ...hu!, dbUuid: undefined }));
      component.editing.edit(0);
      await component.editing.save();
      expect(toast.error).toHaveBeenCalledWith('Error de sistema: ID de HU no válido para guardado');
    });

    it('teclado y arrastre reordenan y renumeran los pasos', () => {
      component.editing.edit(0);
      const steps = () => component.editing.draft()!.steps.map((s) => `${s.numero_paso}:${s.accion}`);
      const key = (init: KeyboardEventInit, i: number) =>
        component.editing.onStepKeydown(new KeyboardEvent('keydown', init), i);
      key({ key: 'ArrowDown', altKey: true }, 0);
      expect(steps()).toEqual(['1:Seleccionar la cuenta', '2:Ingresar a la consulta de saldo']);
      key({ key: 'Enter' }, 0);
      expect(steps()[1]).toBe('2:');
      key({ key: 'Backspace' }, 1);
      expect(steps().length).toBe(2);
      key({ key: 'Enter', shiftKey: true }, 0);
      expect(steps().length).toBe(2);

      component.editing.onDragStart(new DragEvent('dragstart'), 1);
      component.editing.onDragOver(new DragEvent('dragover'), 0);
      expect(component.editing.dropPosition(0)).toBe('above');
      component.editing.onDrop(new DragEvent('drop'), 0);
      expect(steps()).toEqual(['1:Ingresar a la consulta de saldo', '2:Seleccionar la cuenta']);
      expect(component.editing.draggedStep()).toBeNull();
      component.editing.removeStep(0);
      component.editing.removeStep(0);
      expect(steps()).toEqual(['1:']);
    });

    it('elimina los casos seleccionados tras confirmar y guarda la matriz completa', async () => {
      db.getUserStoryWithTestCases.and.resolveTo(null);
      component.selection.toggleAll(true);
      expect(component.selection.allSelected()).toBeTrue();
      component.selection.toggle(0, false);
      component.selection.askToDelete();
      expect(component.selection.deleteMessage()).toContain('eliminar 1 caso(s)');
      void component.selection.confirmDelete();
      await settle();
      expect(titles()).toEqual(['Consultar saldo con cuenta activa']);
      expect(db.saveHuScenariosTransactional).toHaveBeenCalledOnceWith(UUID, [
        jasmine.objectContaining({ title: 'Consultar saldo con cuenta activa' }),
      ]);
      expect(toast.success).toHaveBeenCalledWith('Escenario eliminado correctamente');
    });
  });

  it('si no se puede guardar la eliminación la matriz queda como estaba', async () => {
    await open();
    component.editMatrix();
    const before = titles();
    component.editing.edit(1);
    component.selection.toggle(0, true);
    db.saveHuScenariosTransactional.and.rejectWith(new Error('rls'));
    await component.selection.confirmDelete();
    expect(titles()).toEqual(before);
    expect(component.selection.selected()).toEqual([0]);
    expect(component.editing.rows().map((row) => row.editing)).toEqual([false, true]);

    db.saveHuScenariosTransactional.and.resolveTo();
    db.getUserStoryWithTestCases.and.resolveTo(null);
    await component.selection.confirmDelete();
    expect(component.editing.rows().map((row) => row.editing)).toEqual([true]);
  });

  describe('refinar con IA', () => {
    let stream: Subject<{ content: string }>;

    beforeEach(async () => {
      stream = new Subject();
      ai.refineTestCasesDirectStream.and.returnValue(
        stream as unknown as ReturnType<AiUnifiedService['refineTestCasesDirectStream']>,
      );
      db.getUserStoryWithTestCases.and.resolveTo(null);
      await open();
      component.refine.toggle();
    });

    it('las etiquetas se combinan y se quitan del contexto', () => {
      component.refine.toggleTag('Casos negativos');
      component.refine.toggleTag('Solo 5 escenarios');
      expect(component.refine.context()).toBe('Casos negativos. Solo 5 escenarios');
      component.refine.toggleTag('Casos negativos');
      expect(component.refine.context()).toBe('Solo 5 escenarios');
    });

    it('aplica la respuesta, la guarda y recuerda el contexto', async () => {
      component.refine.context.set(' Solo negativos ');
      component.refine.refine();
      expect(ai.refineTestCasesDirectStream).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ contextSource: 'criteria', codeContext: '' }),
        jasmine.any(Array),
        'Automática',
        'Solo negativos',
      );
      stream.next({
        content: '```json\n{"testCases":[{"title":"T","steps":["a",{"accion":"b"},{"action":"c"}]}]}\n```',
      });
      stream.complete();
      await settle();
      expect(titles()).toEqual(['T']);
      expect(cases()[0].steps.map((s) => s.accion)).toEqual(['a', 'b', 'c']);
      expect(toast.success).toHaveBeenCalledWith('1 escenarios refinados y guardados');
      expect(db.updateUserStoryRefinement).toHaveBeenCalledOnceWith(UUID, 'Solo negativos', 'Automática');
      expect(component.refine.isOpen()).toBeFalse();
    });

    it('conserva los escenarios si la IA falla, responde mal o no se puede guardar', async () => {
      const original = titles();
      component.refine.refine();
      expect(component.refine.error()).toBe('Escribe qué quieres ajustar, ampliar o priorizar.');
      component.refine.context.set('x');
      component.refine.refine();
      stream.next({ content: 'no es json' });
      stream.complete();
      await settle();
      expect(component.refine.error()).toBe('La IA no devolvió escenarios válidos. Intenta de nuevo.');

      stream = new Subject();
      ai.refineTestCasesDirectStream.and.returnValue(
        stream as unknown as ReturnType<AiUnifiedService['refineTestCasesDirectStream']>,
      );
      component.refine.refine();
      stream.error({ userMessage: 'Sin cupo' });
      expect(component.refine.error()).toBe('Sin cupo');
      expect(component.refine.isRefining()).toBeFalse();

      db.saveHuScenariosTransactional.and.rejectWith(new Error('rls'));
      expect(await component.refine.applyFromAgent([{ ...buildDetailedTestCases()[0], title: 'IA' }], 'r')).toBeFalse();
      expect(toast.error).toHaveBeenCalledWith('No se pudo guardar: rls');
      expect(titles()).toEqual(original);
    });

    it('el agente aplica su propuesta y se recarga con los ids de la base de datos', async () => {
      db.getUserStoryWithTestCases.and.resolveTo(buildDbUserStory());
      expect(await component.refine.applyFromAgent(buildDetailedTestCases(), 'Aplicado')).toBeTrue();
      expect(toast.success).toHaveBeenCalledWith('Aplicado');
      expect(cases().map((tc) => tc.dbId)).toEqual(['tc-1']);
      component.editMatrix();
      expect(await component.refine.applyFromAgent([], 'x')).toBeFalse();
    });
  });
});
