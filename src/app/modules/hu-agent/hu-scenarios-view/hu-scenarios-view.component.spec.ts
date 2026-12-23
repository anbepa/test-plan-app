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
  const cases = () => component.hu!.detailedTestCases!;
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
      expect(component.hu!.dbUuid).toBe(UUID);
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
      expect(component.testPlanTitle).toBe('Plan 9');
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
    component.tcSearch = 'BLOQUEADA';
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
      expect(component.exportMenuOpen).toBeTrue();
      close();
      expect(component.exportMenuOpen).toBeFalse();
    }
  });

  it('exporta solo la HU en Word, Excel y PDF', async () => {
    await open();
    component.toggleExportMenu(event());
    await component.exportMatrix('docx', event());
    expect(component.exportMenuOpen).toBeFalse();
    expect(exporter.exportToDOCX).toHaveBeenCalledOnceWith(component.hu!);
    await component.exportMatrix('xlsx', event());
    expect(component.matrixExporter()!.generateMatrixExcel).toHaveBeenCalledOnceWith(component.hu!);
    await component.exportMatrix('pdf', event());
    expect(exporter.exportScenariosToPDF).toHaveBeenCalledOnceWith(component.hu!, 'Plan de pagos');
    expect(toast.success).toHaveBeenCalledWith('Escenarios PDF descargados exitosamente');
    exporter.exportScenariosToPDF.and.rejectWith(new Error('sin fuente'));
    await component.exportMatrix('pdf', event());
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
      component.handleMenuEdit(0, event());
      cases()[0].title = 'Nuevo título';
      component.addStepToTestCase(0);
      await component.saveEditTestCase(0);
      expect(db.saveSingleTestCase).toHaveBeenCalledOnceWith(UUID, jasmine.objectContaining({ title: 'Nuevo título' }));
      expect(cases()[0].dbId).toBe('tc-9');
      expect(cases()[0].steps.map((s) => s.numero_paso)).toEqual([1, 2]);
      expect(toast.success).toHaveBeenCalledWith('Escenario guardado correctamente');
      expect(sync.publishHuUpdate).toHaveBeenCalledWith(component.hu!, 'plan-1', 'viewer');
      expect(component.isEditingTestCase(0)).toBeFalse();
    });

    it('cancelar restaura el caso original', () => {
      component.startEditTestCase(0);
      cases()[0].title = 'X';
      cases()[0].steps[0].accion = 'X';
      component.cancelEditTestCase(0);
      expect(cases()[0]).toEqual(buildDetailedTestCases()[0]);
    });

    it('un caso nuevo se edita arriba y al guardar queda de último', async () => {
      db.saveSingleTestCase.and.callFake(async (_id, tc) => tc);
      component.selectedTestCaseIndexes = [0];
      button('+ Agregar Caso').click();
      expect(cases().length).toBe(3);
      expect(component.selectedTestCaseIndexes).toEqual([1]);
      cases()[0].title = 'Caso nuevo';
      await component.saveEditTestCase(0);
      expect(titles()[2]).toBe('Caso nuevo');
    });

    it('un caso nuevo vacío se descarta; uno sin título no se guarda', async () => {
      component.addNewTestCase();
      await component.saveEditTestCase(0);
      expect(cases().length).toBe(2);
      expect(toast.warning).toHaveBeenCalledWith(jasmine.stringContaining('escenario vacío'));
      component.startEditTestCase(0);
      cases()[0].title = '';
      await component.saveEditTestCase(0);
      expect(toast.warning).toHaveBeenCalledWith('El escenario debe tener un título para poder guardarse.');
      expect(db.saveSingleTestCase).not.toHaveBeenCalled();
      expect(component.isEditingTestCase(0)).toBeTrue();
    });

    it('si guardar falla o no hay UUID avisa', async () => {
      db.saveSingleTestCase.and.rejectWith(new Error('x'));
      component.startEditTestCase(0);
      await component.saveEditTestCase(0);
      expect(toast.error).toHaveBeenCalledWith('Error al guardar el escenario');
      component.hu!.dbUuid = undefined;
      component.startEditTestCase(0);
      await component.saveEditTestCase(0);
      expect(toast.error).toHaveBeenCalledWith('Error de sistema: ID de HU no válido para guardado');
    });

    it('teclado y arrastre reordenan y renumeran los pasos', () => {
      component.startEditTestCase(0);
      const steps = () => cases()[0].steps.map((s) => `${s.numero_paso}:${s.accion}`);
      const key = (init: KeyboardEventInit, i: number) =>
        component.onStepKeydown(new KeyboardEvent('keydown', init), 0, i);
      key({ key: 'ArrowDown', altKey: true }, 0);
      expect(steps()).toEqual(['1:Seleccionar la cuenta', '2:Ingresar a la consulta de saldo']);
      key({ key: 'Enter' }, 0);
      expect(steps()[1]).toBe('2:');
      key({ key: 'Backspace' }, 1);
      expect(steps().length).toBe(2);
      key({ key: 'Enter', shiftKey: true }, 0);
      expect(steps().length).toBe(2);

      component.onStepDragStart(new DragEvent('dragstart'), 0, 1);
      component.onStepDragOver(new DragEvent('dragover'), 0, 0);
      expect(component.stepDropPosition(0, 0)).toBe('above');
      component.onStepDrop(new DragEvent('drop'), 0, 0);
      expect(steps()).toEqual(['1:Ingresar a la consulta de saldo', '2:Seleccionar la cuenta']);
      expect(component.dragStep).toBeNull();
      component.removeStepFromTestCase(0, 0);
      component.removeStepFromTestCase(0, 0);
      expect(steps()).toEqual(['1:']);
    });

    it('elimina los casos seleccionados tras confirmar y guarda la matriz completa', async () => {
      db.getUserStoryWithTestCases.and.resolveTo(null);
      component.onToggleSelectAllTestCases(true);
      expect(component.areAllTestCasesSelected()).toBeTrue();
      component.onTestCaseSelectionChange(0, false);
      component.requestDeleteSelectedTestCases();
      expect(component.deleteModalMessage).toContain('eliminar 1 caso(s)');
      component.onConfirmDeleteTestCase();
      await settle();
      expect(titles()).toEqual(['Consultar saldo con cuenta activa']);
      expect(db.saveHuScenariosTransactional).toHaveBeenCalledOnceWith(UUID, [
        jasmine.objectContaining({ title: 'Consultar saldo con cuenta activa' }),
      ]);
      expect(toast.success).toHaveBeenCalledWith('Escenario eliminado correctamente');
    });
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
      component.toggleRefinePanel();
    });

    it('las etiquetas se combinan y se quitan del contexto', () => {
      component.toggleRefineTag('Casos negativos');
      component.toggleRefineTag('Solo 5 escenarios');
      expect(component.refineContext).toBe('Casos negativos. Solo 5 escenarios');
      component.toggleRefineTag('Casos negativos');
      expect(component.refineContext).toBe('Solo 5 escenarios');
    });

    it('aplica la respuesta, la guarda y recuerda el contexto', async () => {
      component.refineContext = ' Solo negativos ';
      component.refineWithContext();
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
      expect(component.isRefinePanelOpen).toBeFalse();
    });

    it('conserva los escenarios si la IA falla, responde mal o no se puede guardar', async () => {
      const original = titles();
      component.refineWithContext();
      expect(component.refineError).toBe('Escribe qué quieres ajustar, ampliar o priorizar.');
      component.refineContext = 'x';
      component.refineWithContext();
      stream.next({ content: 'no es json' });
      stream.complete();
      await settle();
      expect(component.refineError).toBe('La IA no devolvió escenarios válidos. Intenta de nuevo.');

      stream = new Subject();
      ai.refineTestCasesDirectStream.and.returnValue(
        stream as unknown as ReturnType<AiUnifiedService['refineTestCasesDirectStream']>,
      );
      component.refineWithContext();
      stream.error({ userMessage: 'Sin cupo' });
      expect(component.refineError).toBe('Sin cupo');
      expect(component.isRefining).toBeFalse();

      db.saveHuScenariosTransactional.and.rejectWith(new Error('rls'));
      expect(await component.applyAgentScenarios([{ ...buildDetailedTestCases()[0], title: 'IA' }], 'r')).toBeFalse();
      expect(toast.error).toHaveBeenCalledWith('No se pudo guardar: rls');
      expect(titles()).toEqual(original);
    });

    it('el agente aplica su propuesta y se recarga con los ids de la base de datos', async () => {
      db.getUserStoryWithTestCases.and.resolveTo(buildDbUserStory());
      expect(await component.applyAgentScenarios(buildDetailedTestCases(), 'Aplicado')).toBeTrue();
      expect(toast.success).toHaveBeenCalledWith('Aplicado');
      expect(cases().map((tc) => tc.dbId)).toEqual(['tc-1']);
      component.isEditingMode = true;
      expect(await component.applyAgentScenarios([], 'x')).toBeFalse();
    });
  });
});
