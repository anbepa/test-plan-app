import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import type { UserStoryRecord } from '@domain/models/user-story/gateway/user-story.gateway';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { FakePorts, createFakePorts, provideFakePorts } from '../../../../testing/fake-ports';
import { buildHuData } from '../../../../testing/fixtures/hu.fixture';
import { buildDbUserStory } from '../../../../testing/fixtures/test-plan.fixture';
import { TestCaseRefinerComponent } from './test-case-refiner.component';

const UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('TestCaseRefinerComponent', () => {
  let fixture: ComponentFixture<TestCaseRefinerComponent>;
  let component: TestCaseRefinerComponent;
  let ports: FakePorts;
  let db: jasmine.SpyObj<DatabaseService>;
  let toast: jasmine.SpyObj<ToastService>;
  const titles = () => component.cases.rows().map((row) => row.tc.title);
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';

  async function open(): Promise<void> {
    spyOn(TestBed.inject(Router), 'getCurrentNavigation').and.returnValue({
      extras: { state: { hu: buildHuData({ dbUuid: UUID }), testPlanId: 'plan-1' } },
    } as unknown as ReturnType<Router['getCurrentNavigation']>);
    fixture = TestBed.createComponent(TestCaseRefinerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    localStorage.removeItem('hu_sync_cache');
    spyOn(console, 'error');
    ports = createFakePorts();
    ports.userStories.findWithTestCases.and.resolveTo({ ...buildDbUserStory(), id: UUID } as UserStoryRecord);
    db = jasmine.createSpyObj<DatabaseService>('DatabaseService', [
      'saveSingleTestCase',
      'smartUpdateUserStoryTestCases',
    ]);
    db.smartUpdateUserStoryTestCases.and.resolveTo();
    db.saveSingleTestCase.and.callFake(async (_id, tc) => ({ ...tc, dbId: tc.dbId ?? 'tc-nuevo' }));
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error']);
    await TestBed.configureTestingModule({
      imports: [TestCaseRefinerComponent],
      providers: [
        provideRouter([]),
        ...provideFakePorts(ports),
        { provide: DatabaseService, useValue: db },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents();
  });

  afterEach(() => localStorage.removeItem('hu_sync_cache'));

  it('sin datos avisa y vuelve a la lista de planes', () => {
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    TestBed.createComponent(TestCaseRefinerComponent).detectChanges();
    expect(toast.error).toHaveBeenCalledWith('No se encontraron datos para editar');
    expect(navigate).toHaveBeenCalledWith(['/viewer']);
  });

  it('muestra los casos de la base de datos y guarda solo el que se edita', async () => {
    await open();
    expect(titles()).toEqual(['Pago exitoso']);
    component.cases.edit(0);
    component.cases.patch({ title: ' Pago con tarjeta ' });
    component.cases.addStep();
    await component.cases.save();
    expect(db.saveSingleTestCase).toHaveBeenCalledOnceWith(
      UUID,
      jasmine.objectContaining({ title: 'Pago con tarjeta', dbId: 'tc-1' }),
      0,
    );
    expect(component.refiner.cases()[0].steps.length).toBe(2);
    fixture.detectChanges();
    expect(text()).toContain('Pago con tarjeta');
  });

  it('un caso nuevo va de primero; al cancelar o fallar no queda en la lista', async () => {
    await open();
    component.cases.addCase();
    expect(titles()).toEqual(['Nuevo caso de prueba', 'Pago exitoso']);
    component.cases.cancel();
    expect(titles()).toEqual(['Pago exitoso']);
    db.saveSingleTestCase.and.rejectWith(new Error('x'));
    component.cases.addCase();
    await component.cases.save();
    expect(titles()).toEqual(['Pago exitoso']);
    expect(toast.error).toHaveBeenCalledWith(jasmine.stringContaining('Se restauró la versión anterior'));
  });

  it('elimina tras confirmar y restaura el caso si no se pudo guardar', async () => {
    await open();
    component.cases.toggleAll(true);
    component.cases.askToDelete(component.cases.selected());
    expect(component.cases.deleteMessage()).toBe('¿Eliminar el caso "Pago exitoso"?');
    db.smartUpdateUserStoryTestCases.and.rejectWith(new Error('rls'));
    await component.cases.confirmDelete();
    expect(titles()).toEqual(['Pago exitoso']);
    expect(component.cases.selected()).toEqual([0]);

    db.smartUpdateUserStoryTestCases.and.resolveTo();
    component.cases.askToDelete([0]);
    await component.cases.confirmDelete();
    expect(db.smartUpdateUserStoryTestCases).toHaveBeenCalledWith(UUID, []);
    expect(toast.success).toHaveBeenCalledWith('Caso de prueba eliminado y guardado en base de datos');
  });
});
